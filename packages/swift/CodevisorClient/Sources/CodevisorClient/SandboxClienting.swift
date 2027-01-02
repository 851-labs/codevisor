import Foundation

public protocol SandboxClienting: Sendable {
  func sandboxVendors() async throws -> ServerSandboxVendors
  func sandboxProviders() async throws -> [ServerSandboxProvider]
  func createSandboxProvider(_ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider
  func updateSandboxProvider(id: String, _ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider
  func sandboxProfileOptions(id: String) async throws -> SandboxProfileOptions
  func deleteSandboxProviderAndProfiles(id: String) async throws
  func sandboxProfiles() async throws -> [ServerSandboxProfile]
  func createSandboxProfile(_ request: ServerSandboxProfileRequest) async throws -> ServerSandboxProfile
  func updateSandboxProfile(id: String, _ request: ServerSandboxProfileRequest) async throws -> ServerSandboxProfile
  func deleteSandboxProfile(id: String) async throws
  func sandboxAvailability() async throws -> [ServerSandboxAvailability]
  func sandboxes() async throws -> [ServerSandbox]
  func sandbox(id: String) async throws -> ServerSandbox
  func destroySandbox(id: String, discardingChats: Bool) async throws
  func wakeSandbox(id: String) async throws -> ServerSandbox
  func createSandbox(_ request: ServerSandboxRequest) async throws -> ServerSandbox
  func claimSandboxWorkspace(id: String, workspaceId: UUID) async throws -> ServerSandbox
  func chooseSandboxHarness(id: String, harnessId: String) async throws
  func sandboxConsent() async throws -> CloudSandboxConsent?
  func agreeToSandboxStatement(version: Int) async throws -> CloudSandboxConsent
}
