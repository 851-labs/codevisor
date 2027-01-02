import Foundation

public extension SandboxClienting {
  func sandboxConsent() async throws -> CloudSandboxConsent? {
    nil
  }

  func agreeToSandboxStatement(version: Int) async throws -> CloudSandboxConsent {
    throw CodevisorServerClientError.invalidResponse
  }

  func sandboxVendors() async throws -> ServerSandboxVendors {
    ServerSandboxVendors()
  }

  func sandboxProviders() async throws -> [ServerSandboxProvider] {
    []
  }

  func createSandboxProvider(_ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider {
    throw CodevisorServerClientError.invalidResponse
  }

  func updateSandboxProvider(id: String, _ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider
  {
    throw CodevisorServerClientError.invalidResponse
  }

  func sandboxProfileOptions(id: String) async throws -> SandboxProfileOptions {
    SandboxProfileOptions()
  }

  func deleteSandboxProviderAndProfiles(id: String) async throws {}

  func sandboxProfiles() async throws -> [ServerSandboxProfile] {
    []
  }

  func createSandboxProfile(_ request: ServerSandboxProfileRequest) async throws -> ServerSandboxProfile {
    throw CodevisorServerClientError.invalidResponse
  }

  func updateSandboxProfile(id: String, _ request: ServerSandboxProfileRequest) async throws -> ServerSandboxProfile {
    throw CodevisorServerClientError.invalidResponse
  }

  func deleteSandboxProfile(id: String) async throws {}

  func sandboxAvailability() async throws -> [ServerSandboxAvailability] {
    []
  }

  func sandboxes() async throws -> [ServerSandbox] {
    []
  }

  func sandbox(id: String) async throws -> ServerSandbox {
    guard let sandbox = try await sandboxes().first(where: { $0.id == id }) else {
      throw CodevisorServerClientError.invalidResponse
    }
    return sandbox
  }

  func destroySandbox(id: String, discardingChats: Bool) async throws {}
  func destroySandbox(id: String) async throws { try await destroySandbox(id: id, discardingChats: false) }

  func wakeSandbox(id: String) async throws -> ServerSandbox {
    throw CodevisorServerClientError.invalidResponse
  }

  func createSandbox(_ request: ServerSandboxRequest) async throws -> ServerSandbox {
    throw CodevisorServerClientError.invalidResponse
  }

  func claimSandboxWorkspace(id: String, workspaceId: UUID) async throws -> ServerSandbox {
    throw CodevisorServerClientError.invalidResponse
  }

  func chooseSandboxHarness(id: String, harnessId: String) async throws {}
}
