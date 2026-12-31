public struct ServerFeedPerson: Codable, Hashable, Sendable {
  public enum Kind: String, Codable, Sendable {
    case user
    case agent
    case bot
  }

  public var kind: Kind
  public var handle: String
  public var name: String
  public var agentId: String?
  public var machineId: String?
  public var botId: String?
  public var harnessId: String?

  public init(
    kind: Kind, handle: String, name: String, agentId: String? = nil, machineId: String? = nil,
    botId: String? = nil, harnessId: String? = nil
  ) {
    self.kind = kind
    self.handle = handle
    self.name = name
    self.agentId = agentId
    self.machineId = machineId
    self.botId = botId
    self.harnessId = harnessId
  }

  public static let user = ServerFeedPerson(kind: .user, handle: "user", name: "You")

  public var isUser: Bool { kind == .user }

  public func isSamePerson(as other: ServerFeedPerson) -> Bool {
    if isUser || other.isUser { return kind == other.kind }
    return agentId == other.agentId && machineId == other.machineId
  }
}
