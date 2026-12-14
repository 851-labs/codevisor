import Foundation

public struct VoiceCall: Equatable, Sendable {
  public enum Phase: Equatable, Sendable {
    case connecting
    case live
  }

  public let serverId: String
  public let botSessionId: UUID
  public let botName: String
  public var phase: Phase
  public var isMuted: Bool
  public var liveSince: Date?

  public init(
    serverId: String,
    botSessionId: UUID,
    botName: String,
    phase: Phase = .connecting,
    isMuted: Bool = false,
    liveSince: Date? = nil
  ) {
    self.serverId = serverId
    self.botSessionId = botSessionId
    self.botName = botName
    self.phase = phase
    self.isMuted = isMuted
    self.liveSince = liveSince
  }
}

public struct VoiceCallFailure: Equatable, Sendable {
  public let botSessionId: UUID
  public let message: String

  public init(botSessionId: UUID, message: String) {
    self.botSessionId = botSessionId
    self.message = message
  }
}
