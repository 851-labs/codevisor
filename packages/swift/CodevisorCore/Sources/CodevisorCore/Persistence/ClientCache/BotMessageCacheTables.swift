import Foundation

struct BotMessageCacheTables: Sendable {
  static let maxMessagesPerChat = 400

  let database: ClientDatabase

  func write(_ update: BotConversationUpdate, chat: CachedChatKey) throws {
    switch update {
    case let .newest(page): try writeNewest(page, chat: chat)
    case let .older(page, before): try writeOlder(page, before: before, chat: chat)
    case let .message(message): try write(message, chat: chat)
    }
  }

  private func writeNewest(_ page: ServerBotConversationPage, chat: CachedChatKey) throws {
    try database.withTransaction {
      guard try hasTranscript(chat) else { return }

      try deleteMessages(replacedBy: page, chat: chat)
      try upsert(page.messages, olderThanFirst: page.hasMore, chat: chat)
      try trim(chat)
    }
  }

  private func writeOlder(_ page: ServerBotConversationPage, before sequence: Int, chat: CachedChatKey) throws {
    try database.withTransaction {
      guard try oldestSequence(of: chat) == sequence else { return }
      guard try count(of: chat) + page.messages.count <= Self.maxMessagesPerChat else { return }

      try upsert(page.messages, olderThanFirst: page.hasMore, chat: chat)
    }
  }

  private func write(_ message: ServerBotMessage, chat: CachedChatKey) throws {
    try database.withTransaction {
      guard try extendsCachedMessages(message, chat: chat) else { return }

      try upsert(message, hasOlder: true, chat: chat)
      try trim(chat)
    }
  }

  func conversation(of chat: CachedChatKey) throws -> CachedBotConversation? {
    let rows = try database.queryRows(Self.messagesSql, bindings: chat.bindings) { row in
      (payload: row.data(0), hasOlder: row.integer(1) != 0)
    }
    guard let oldest = rows.first else { return nil }

    let decoder = JSONDecoder()
    return CachedBotConversation(
      messages: try rows.map { try decoder.decode(ServerBotMessage.self, from: $0.payload) },
      hasOlder: oldest.hasOlder)
  }

  private func deleteMessages(replacedBy page: ServerBotConversationPage, chat: CachedChatKey) throws {
    guard let oldest = Self.oldest(of: page.messages), try isCached(oldest, chat: chat) else {
      try database.run(Self.deleteMessagesSql, bindings: chat.bindings)
      return
    }

    let kept = Set(page.messages.map(\.id))
    for id in try messageIds(from: oldest.sequence, chat: chat) where !kept.contains(id) {
      try database.run(Self.deleteMessageSql, bindings: chat.bindings + [.text(id)])
    }
  }

  private func messageIds(from sequence: Int, chat: CachedChatKey) throws -> [String] {
    try database.queryRows(Self.idsFromSql, bindings: chat.bindings + [.integer(Int64(sequence))]) { $0.text(0) ?? "" }
  }

  private static func oldest(of messages: [ServerBotMessage]) -> ServerBotMessage? {
    messages.min { $0.sequence < $1.sequence }
  }

  private func upsert(_ messages: [ServerBotMessage], olderThanFirst: Bool, chat: CachedChatKey) throws {
    let oldestId = Self.oldest(of: messages)?.id
    for message in messages {
      try upsert(message, hasOlder: message.id != oldestId || olderThanFirst, chat: chat)
    }
  }

  private func upsert(_ message: ServerBotMessage, hasOlder: Bool, chat: CachedChatKey) throws {
    try database.run(
      Self.upsertSql,
      bindings: chat.bindings + [
        .text(message.id), .integer(Int64(message.sequence)), .integer(hasOlder ? 1 : 0),
        .blob(try JSONEncoder().encode(message)),
      ])
  }

  private func extendsCachedMessages(_ message: ServerBotMessage, chat: CachedChatKey) throws -> Bool {
    if try isCached(message, chat: chat) { return true }
    guard let newest = try newestSequence(of: chat) else { return false }

    return message.sequence > newest
  }

  private func trim(_ chat: CachedChatKey) throws {
    let kept = Int64(Self.maxMessagesPerChat - 1)
    try database.run(Self.deleteBeyondLimitSql, bindings: chat.bindings + chat.bindings + [.integer(kept)])
  }

  private func hasTranscript(_ chat: CachedChatKey) throws -> Bool {
    try !database.queryRows(Self.transcriptExistsSql, bindings: chat.bindings) { _ in true }.isEmpty
  }

  private func isCached(_ message: ServerBotMessage, chat: CachedChatKey) throws -> Bool {
    try !database.queryRows(Self.messageExistsSql, bindings: chat.bindings + [.text(message.id)]) { _ in true }.isEmpty
  }

  private func oldestSequence(of chat: CachedChatKey) throws -> Int? {
    try database.queryRows(Self.oldestSequenceSql, bindings: chat.bindings) { Int($0.integer(0)) }.first
  }

  private func newestSequence(of chat: CachedChatKey) throws -> Int? {
    try database.queryRows(Self.newestSequenceSql, bindings: chat.bindings) { Int($0.integer(0)) }.first
  }

  private func count(of chat: CachedChatKey) throws -> Int {
    try database.queryRows(Self.countSql, bindings: chat.bindings) { Int($0.integer(0)) }.first ?? 0
  }

  private static let upsertSql = """
    INSERT INTO cache_bot_messages (machine_id, chat_id, message_id, sequence, has_older, payload)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(machine_id, chat_id, message_id) DO UPDATE SET
        sequence = excluded.sequence,
        has_older = excluded.has_older,
        payload = excluded.payload
    """
  private static let messagesSql = """
    SELECT payload, has_older FROM cache_bot_messages
    WHERE machine_id = ? AND chat_id = ? ORDER BY sequence
    """
  private static let idsFromSql = """
    SELECT message_id FROM cache_bot_messages
    WHERE machine_id = ? AND chat_id = ? AND sequence >= ?
    """
  private static let messageExistsSql =
    "SELECT 1 FROM cache_bot_messages WHERE machine_id = ? AND chat_id = ? AND message_id = ?"
  private static let transcriptExistsSql = "SELECT 1 FROM cache_transcripts WHERE machine_id = ? AND chat_id = ?"
  private static let oldestSequenceSql = """
    SELECT sequence FROM cache_bot_messages
    WHERE machine_id = ? AND chat_id = ? ORDER BY sequence LIMIT 1
    """
  private static let newestSequenceSql = """
    SELECT sequence FROM cache_bot_messages
    WHERE machine_id = ? AND chat_id = ? ORDER BY sequence DESC LIMIT 1
    """
  private static let countSql = "SELECT COUNT(*) FROM cache_bot_messages WHERE machine_id = ? AND chat_id = ?"
  private static let deleteMessageSql =
    "DELETE FROM cache_bot_messages WHERE machine_id = ? AND chat_id = ? AND message_id = ?"
  private static let deleteMessagesSql = "DELETE FROM cache_bot_messages WHERE machine_id = ? AND chat_id = ?"
  private static let deleteBeyondLimitSql = """
    DELETE FROM cache_bot_messages
    WHERE machine_id = ? AND chat_id = ? AND sequence < (
        SELECT sequence FROM cache_bot_messages
        WHERE machine_id = ? AND chat_id = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?
    )
    """
}
