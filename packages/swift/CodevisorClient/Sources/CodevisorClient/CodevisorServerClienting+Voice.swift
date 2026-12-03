import Foundation

public extension CodevisorServerClienting {
  func voiceSettings() async throws -> ServerVoiceSettings {
    throw CodevisorServerClientError.invalidResponse
  }

  func updateVoiceSettings(_ request: ServerUpdateVoiceSettingsRequest) async throws -> ServerVoiceSettings {
    throw CodevisorServerClientError.invalidResponse
  }

  func startVoiceCall(_ request: ServerStartVoiceCallRequest) async throws -> ServerVoiceCall {
    throw CodevisorServerClientError.invalidResponse
  }

  func startVoicePreview(_ request: ServerStartVoicePreviewRequest) async throws -> ServerVoicePreview {
    throw CodevisorServerClientError.invalidResponse
  }

  func endVoiceCall(id: String) async throws {
    throw CodevisorServerClientError.invalidResponse
  }
}
