import Foundation

public struct ServerVoiceCall: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var sessionId: String
  public var sdp: String

  public init(id: String, sessionId: String, sdp: String) {
    self.id = id
    self.sessionId = sessionId
    self.sdp = sdp
  }
}

public struct ServerStartVoiceCallRequest: Codable, Equatable, Sendable {
  public var sessionId: String
  public var sdp: String

  public init(sessionId: String, sdp: String) {
    self.sessionId = sessionId
    self.sdp = sdp
  }
}
