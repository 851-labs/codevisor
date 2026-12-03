import Foundation
import Observation

@MainActor
@Observable
public final class VoiceSettingsModel {
  public static let syncNamespace = "voice"

  public private(set) var settings: ServerVoiceSettings?
  public private(set) var errorMessage: String?
  public private(set) var isSaving = false
  @ObservationIgnored private let client: any CodevisorServerClienting

  public init(client: any CodevisorServerClienting) {
    self.client = client
  }

  public func load() async {
    await apply { try await self.client.voiceSettings() }
  }

  public func saveApiKey(_ apiKey: String) async {
    let trimmed = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    await save(ServerUpdateVoiceSettingsRequest(apiKey: trimmed))
  }

  public func removeApiKey() async {
    await save(ServerUpdateVoiceSettingsRequest(apiKey: ""))
  }

  public func chooseVoice(_ id: String) async {
    guard id != settings?.voice else { return }
    await save(ServerUpdateVoiceSettingsRequest(voice: id))
  }

  private func save(_ change: ServerUpdateVoiceSettingsRequest) async {
    isSaving = true
    defer { isSaving = false }
    await apply { try await self.client.updateVoiceSettings(change) }
  }

  private func apply(_ request: () async throws -> ServerVoiceSettings) async {
    do {
      settings = try await request()
      errorMessage = nil
    } catch {
      errorMessage = error.localizedDescription
    }
  }
}
