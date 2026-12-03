import Foundation

public struct ServerVoicePreview: Codable, Equatable, Sendable {
  public var voice: String
  public var audio: Data

  public init(voice: String, audio: Data) {
    self.voice = voice
    self.audio = audio
  }
}

public struct ServerStartVoicePreviewRequest: Codable, Equatable, Sendable {
  public var voice: String

  public init(voice: String) {
    self.voice = voice
  }
}
