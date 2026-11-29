import Foundation

@MainActor
final class SessionLookup {
  private typealias Key = ProjectListModel.SessionKey

  private var sessions: [ChatSession] = []
  private var positions: [Key: Int] = [:]
  private var positionsById: [UUID: Int] = [:]
  private var ownedChats: [UUID: [ChatSession]] = [:]
  private var entries: [Key: SessionEntry] = [:]

  func index(_ sessions: [ChatSession]) {
    self.sessions = sessions
    positions = Self.positions(of: sessions)
    positionsById = Dictionary(
      sessions.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { first, _ in first })
    ownedChats = Self.ownedChats(in: sessions)
    for (key, entry) in entries {
      entry.update(session: session(at: key), ownedChats: ownedChats[key.id] ?? [])
    }
  }

  func entry(_ id: UUID, serverId: String) -> SessionEntry {
    let key = Key(serverId: serverId, id: id)
    if let existing = entries[key] { return existing }
    let created = SessionEntry(session: session(at: key), ownedChats: ownedChats[id] ?? [])
    entries[key] = created
    return created
  }

  func position(ofAnyServer id: UUID) -> Int? {
    positionsById[id]
  }

  private func session(at key: Key) -> ChatSession? {
    positions[key].map { sessions[$0] }
  }

  private static func positions(of sessions: [ChatSession]) -> [Key: Int] {
    var positions: [Key: Int] = [:]
    positions.reserveCapacity(sessions.count)
    for (index, session) in sessions.enumerated() {
      positions[Key(serverId: session.serverId, id: session.id)] = index
    }
    return positions
  }

  private static func ownedChats(in sessions: [ChatSession]) -> [UUID: [ChatSession]] {
    var owned: [UUID: [ChatSession]] = [:]
    for session in sessions where !session.isArchived {
      guard let owner = session.ownerAgent else { continue }
      owned[owner.agentId, default: []].append(session)
    }
    return owned
  }
}
