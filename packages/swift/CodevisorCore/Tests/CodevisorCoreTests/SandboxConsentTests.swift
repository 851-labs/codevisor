import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

private final class ConsentFake: SandboxClienting, @unchecked Sendable {
  var calls: [String] = []
  var agreed = false

  func sandboxConsent() async throws -> CloudSandboxConsent? {
    CloudSandboxConsent(agreed: agreed, statementVersion: 1)
  }

  func agreeToSandboxStatement(version: Int) async throws -> CloudSandboxConsent {
    calls.append("agree \(version)")
    agreed = true
    return CloudSandboxConsent(agreed: true, statementVersion: version)
  }

  func deleteSandboxProviderAndProfiles(id: String) async throws {
    calls.append("delete \(id)")
    agreed = false
  }

  func createSandboxProvider(_ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider {
    calls.append("add \(request.vendor)")
    return ServerSandboxProvider(id: "new", vendor: request.vendor)
  }
}

@MainActor
@Suite("Agreeing to Codevisor Cloud storing what sandboxes need")
struct SandboxConsentTests {
  @Test("Sandboxes ask to be enabled once, and adding a provider afterwards asks nothing")
  func enablingOnce() async throws {
    let client = ConsentFake()
    let model = SandboxSettingsModel()
    await model.load(from: client, machines: [])
    let vendor = ServerSandboxVendor(
      id: "daytona", displayName: "Daytona", sandboxNoun: "Daytona sandbox", platform: "linux", tested: true,
      providerFields: [.init(key: "apiKey", label: "API key", type: .secret, required: true)], profileFields: [])
    var draft = SandboxProviderDraft(vendor: vendor)
    draft.fields.text["apiKey"] = "dtn_key"

    #expect(model.needsEnabling)
    await model.enable(using: client)
    #expect(!model.needsEnabling)
    _ = await model.save(draft, using: client)

    #expect(client.calls == ["agree 1", "add daytona"])
  }

  @Test("Removing the last cloud provider turns sandboxes off, so the enable screen comes back")
  func removingLastProviderDisables() async throws {
    let client = ConsentFake()
    client.agreed = true
    let model = SandboxSettingsModel()
    await model.load(from: client, machines: [])
    #expect(!model.needsEnabling)

    _ = await model.delete(ServerSandboxProvider(id: "acct", vendor: "daytona"), on: [], cloud: client)

    #expect(client.calls == ["delete acct"])
    #expect(model.needsEnabling)
  }
}
