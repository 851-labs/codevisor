import Foundation

public struct ServerVoiceOption: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var title: String
  public var detail: String

  public init(id: String, title: String, detail: String) {
    self.id = id
    self.title = title
    self.detail = detail
  }
}

public struct ServerVoiceSettings: Codable, Equatable, Sendable {
  public var hasApiKey: Bool
  public var voice: String
  public var voices: [ServerVoiceOption]

  public init(hasApiKey: Bool, voice: String, voices: [ServerVoiceOption]) {
    self.hasApiKey = hasApiKey
    self.voice = voice
    self.voices = voices
  }
}

public struct ServerUpdateVoiceSettingsRequest: Codable, Equatable, Sendable {
  public var apiKey: String?
  public var voice: String?

  public init(apiKey: String? = nil, voice: String? = nil) {
    self.apiKey = apiKey
    self.voice = voice
  }
}
