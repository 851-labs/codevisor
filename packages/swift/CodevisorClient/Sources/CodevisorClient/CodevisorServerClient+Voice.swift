import Foundation

extension CodevisorServerClient {
  public func voiceSettings() async throws -> ServerVoiceSettings {
    try await get("/v1/voice/settings")
  }

  public func updateVoiceSettings(_ request: ServerUpdateVoiceSettingsRequest) async throws -> ServerVoiceSettings {
    try await send("/v1/voice/settings", method: "PUT", body: request)
  }

  public func startVoiceCall(_ request: ServerStartVoiceCallRequest) async throws -> ServerVoiceCall {
    try await send("/v1/voice/calls", method: "POST", body: request)
  }

  public func startVoicePreview(_ request: ServerStartVoicePreviewRequest) async throws -> ServerVoicePreview {
    try await send("/v1/voice/previews", method: "POST", body: request)
  }

  public func endVoiceCall(id: String) async throws {
    try await sendNoResponse("/v1/voice/calls/\(pathComponent(id))", method: "DELETE")
  }
}
