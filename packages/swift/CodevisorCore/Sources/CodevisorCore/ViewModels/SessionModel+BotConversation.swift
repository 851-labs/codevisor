import ACPKit
import Foundation

extension SessionModel {
  static let botConversationPageSize = 50

  public var transcriptBotConversation: TranscriptBotConversation? {
    transcriptBotConversation(adding: [])
  }

  func transcriptBotConversation(adding queued: [UnsentBotMessage]) -> TranscriptBotConversation? {
    guard presentsBotConversation else { return nil }
    let deliveredIDs = botLog.normalizedIDs
    let unsent = BotConversationTimeline.merging(
      queued, into: unsentBotMessages(excluding: deliveredIDs), deliveredIDs: deliveredIDs)
    return TranscriptBotConversation(
      messages: BotConversationTimeline.messages(delivered: botLog, unsent: unsent),
      isWorking: isSending
    )
  }

  func sendBotMessage(_ message: UserMessage, afterSequence: Int?) async {
    errorMessage = nil
    harnessAuthenticationErrorMessage = nil
    await sendOutgoing(message, delivery: nil, afterBotSequence: afterSequence)
  }

  private func unsentBotMessages(excluding deliveredIDs: Set<String>) -> [UnsentBotMessage] {
    let deliveries = transcriptDeliveries
    let unsent = outgoingMessages.filter { !deliveredIDs.contains($0.message.id.uuidString.lowercased()) }
    return unsent.map { Self.unsentBotMessage($0, delivery: deliveries[$0.message.id]) }
  }

  private static func unsentBotMessage(_ outgoing: OutgoingMessage, delivery: TranscriptDelivery?) -> UnsentBotMessage {
    let message = outgoing.message
    return UnsentBotMessage(
      message: TranscriptBotMessage(
        id: message.id.uuidString.lowercased(), sender: .user, text: message.text,
        attachments: message.attachments, delivery: delivery, localSentAt: outgoing.sentAt),
      afterSequence: outgoing.afterBotSequence)
  }

  public func presentBotConversation() {
    presentsBotConversation = true
  }

  func showCachedBotConversation(_ cached: CachedBotConversation) {
    guard botLog.isEmpty, !hasLoadedBotConversation else { return }

    botLog.replace(with: cached.messages)
    hasOlderBotMessages = cached.hasOlder
  }

  func loadBotConversation(preloaded: ServerBotConversationPage?) async {
    if let preloaded { return adoptBotConversation(preloaded) }
    guard presentsBotConversation, !isLoadingBotConversation else { return }

    isLoadingBotConversation = true
    defer { isLoadingBotConversation = false }
    do {
      adoptBotConversation(try await newestBotConversation())
    } catch {
      if !isTaskCancellation(error) { errorMessage = serverErrorMessage(error) }
    }
  }

  func refreshBotConversation() async {
    guard presentsBotConversation,
      let page = try? await transport.botConversation(before: nil, limit: Self.botConversationPageSize)
    else { return }

    adoptBotConversation(page)
  }

  @discardableResult
  public func loadOlderBotMessages() async -> Int {
    guard hasOlderBotMessages, !isLoadingOlderBotMessages, let oldest = botLog.firstSequence else { return 0 }
    isLoadingOlderBotMessages = true
    defer { isLoadingOlderBotMessages = false }
    guard
      let page = try? await transport.botConversation(
        before: oldest, limit: Self.botConversationPageSize)
    else { return 0 }
    botLog.prepend(page.messages)
    hasOlderBotMessages = page.hasMore
    onBotConversationUpdate?(.older(page, before: oldest))
    return page.messages.count
  }

  func upsertBotMessage(_ message: ServerBotMessage) {
    mergeBotMessage(message)
    onBotConversationUpdate?(.message(message))
  }

  private func mergeBotMessage(_ message: ServerBotMessage) {
    if let id = UUID(uuidString: message.id) { confirmOutgoing(id) }
    botLog.upsert(message)
  }

  private func adoptBotConversation(_ page: ServerBotConversationPage) {
    if botLog.isEmpty || leavesGap(page) {
      botLog.replace(with: page.messages)
      hasOlderBotMessages = page.hasMore
    } else {
      for message in page.messages { mergeBotMessage(message) }
    }
    hasLoadedBotConversation = true
    if !page.messages.isEmpty { onBotConversationUpdate?(.newest(page)) }
  }

  private func leavesGap(_ page: ServerBotConversationPage) -> Bool {
    guard let newestKnown = botLog.lastSequence, let oldestFetched = page.messages.map(\.sequence).min() else {
      return false
    }
    return oldestFetched > newestKnown + 1
  }

  private func newestBotConversation() async throws -> ServerBotConversationPage {
    while true {
      do {
        return try await transport.botConversation(before: nil, limit: Self.botConversationPageSize)
      } catch  where ServerConnectionLoss.isConnectionLoss(error) {
        let reconnected = await transport.waitUntilConnected()
        try Task.checkCancellation()
        guard reconnected else { throw error }
      }
    }
  }

  static func sentAt(_ value: String) -> Date? {
    ServerTimestamp.date(from: value)
  }
}
