import Foundation
import Testing

@testable import CodevisorClient

private actor Calls {
  var log: [String] = []
  func add(_ call: String) { log.append(call) }
}

private struct FakeSandboxes: SandboxClienting {
  let name: String
  let calls: Calls
  var listed: [ServerSandbox] = []
  var providers: [ServerSandboxProvider] = []

  func sandboxes() async throws -> [ServerSandbox] { listed }
  func sandboxProviders() async throws -> [ServerSandboxProvider] { providers }

  func destroySandbox(id: String, discardingChats: Bool) async throws {
    await calls.add("\(name) destroy \(id)\(discardingChats ? " with its chats" : "")")
  }

  func wakeSandbox(id: String) async throws -> ServerSandbox {
    await calls.add("\(name) wake \(id)")
    return ServerSandbox(id: id, vendor: "daytona", name: id, state: "ready")
  }

  func createSandboxProvider(_ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider {
    await calls.add("\(name) add \(request.vendor)")
    return ServerSandboxProvider(id: "new", vendor: request.vendor)
  }
}

@Suite("Routing sandboxes between Codevisor Cloud and a Mac")
struct RoutedSandboxClientTests {
  @Test("Cloud providers go to the cloud, a Mac's own providers to the Mac")
  func routesByProvider() async throws {
    let calls = Calls()
    let routed = RoutedSandboxClient(
      cloud: FakeSandboxes(
        name: "cloud", calls: calls, listed: [ServerSandbox(id: "box", vendor: "daytona", name: "box", state: "paused")]
      ),
      machine: FakeSandboxes(name: "mac", calls: calls))

    _ = try await routed.createSandboxProvider(ServerSandboxProviderRequest(vendor: "daytona", label: nil, values: [:]))
    _ = try await routed.createSandboxProvider(ServerSandboxProviderRequest(vendor: "tart", label: nil, values: [:]))
    _ = try await routed.wakeSandbox(id: "box")

    #expect(await calls.log == ["cloud add daytona", "mac add tart", "cloud wake box"])
  }

  @Test("Only a deletion that discards the chats says so, also on its way through")
  func discardsChatsOnlyWhenAsked() async throws {
    let calls = Calls()
    let cloud = CloudSandboxClient { method, path, _ in
      await calls.add("\(method) \(path)")
      return (Data(), 202)
    }
    let routed = RoutedSandboxClient(cloud: nil, machine: FakeSandboxes(name: "mac", calls: calls))

    try await cloud.destroySandbox(id: "box")
    try await cloud.destroySandbox(id: "box", discardingChats: true)
    try await routed.destroySandbox(id: "box", discardingChats: true)

    #expect(
      await calls.log == [
        "DELETE /api/sandboxes/box", "DELETE /api/sandboxes/box?discardChats=true", "mac destroy box with its chats",
      ])
  }

  @Test("Lists both, without counting a sandbox the Mac passed through twice")
  func mergesLists() async throws {
    let calls = Calls()
    let box = ServerSandbox(id: "box", vendor: "daytona", name: "box", state: "ready")
    let vm = ServerSandbox(id: "vm", vendor: "tart", name: "vm", state: "ready")
    let routed = RoutedSandboxClient(
      cloud: FakeSandboxes(name: "cloud", calls: calls, listed: [box]),
      machine: FakeSandboxes(name: "mac", calls: calls, listed: [box, vm]))

    #expect(try await routed.sandboxes().map(\.id) == ["box", "vm"])
  }

  @Test("Recognizes the cloud asking for agreement first")
  func consentNeeded() {
    let needed = CodevisorServerClientError.httpStatus(
      409, #"{"error":"Agree first","code":"sandboxConsentNeeded","details":{"x":1}}"#)
    let other = CodevisorServerClientError.httpStatus(409, #"{"error":"busy"}"#)

    #expect(CloudSandboxConsent.isNeeded(by: needed))
    #expect(!CloudSandboxConsent.isNeeded(by: other))
  }
}
