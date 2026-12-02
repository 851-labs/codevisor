import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCloud

@Suite("Cloud endpoints")
struct CloudEndpointsTests {
  static let server = URL(string: "https://cloud.codevisor.dev")!
  static let api = URL(string: "https://api.codevisor.dev")!
  static let realtime = URL(string: "https://realtime.codevisor.dev")!

  static func directory() -> CloudEndpointDirectory {
    let suite = "CloudEndpointsTests.\(UUID().uuidString)"
    return CloudEndpointDirectory(defaults: UserDefaults(suiteName: suite)!)
  }

  static func discovery(advertising: Bool) -> Data {
    let endpoints =
      advertising
      ? #","endpoints":{"api":"https://api.codevisor.dev","realtime":"https://realtime.codevisor.dev"}"#
      : ""
    return Data(#"{"service":"codevisor-cloud"\#(endpoints)}"#.utf8)
  }

  static func ok(_ request: URLRequest, _ body: Data = Data("{}".utf8)) -> (Data, URLResponse) {
    (body, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
  }

  @Test("Uses the server address until discovery advertises others, and again once it stops")
  func directoryChoosesAddresses() {
    let directory = Self.directory()
    #expect(directory.baseURL(.api, for: Self.server) == Self.server)

    directory.record(CloudEndpointAddresses(api: Self.api, realtime: Self.realtime), for: Self.server)
    #expect(directory.baseURL(.api, for: Self.server) == Self.api)
    #expect(directory.baseURL(.realtime, for: Self.server) == Self.realtime)

    directory.record(nil, for: Self.server)
    #expect(directory.baseURL(.api, for: Self.server) == Self.server)
  }

  @Test("Discovery is refreshed at most every ten minutes per server")
  func refreshIsThrottled() {
    let directory = Self.directory()
    let now = Date()
    #expect(directory.claimRefresh(for: Self.server, now: now))
    #expect(!directory.claimRefresh(for: Self.server, now: now.addingTimeInterval(60)))
    #expect(directory.claimRefresh(for: Self.server, now: now.addingTimeInterval(601)))
  }

  @Test("Discovery stays on the server and records what it advertises; API calls then go to the api address")
  func clientRoutesThroughDiscovery() async throws {
    let directory = Self.directory()
    let seen = EndpointRequestLog()
    let client = CloudAccountClient(baseURL: Self.server, endpoints: directory) { request in
      seen.append(request.url!.absoluteString)
      if request.url!.path == "/.well-known/codevisor" {
        return Self.ok(request, Self.discovery(advertising: true))
      }
      return Self.ok(request, Data(#"{"machines":[]}"#.utf8))
    }

    let info = try await client.discover()
    #expect(info.endpoints == CloudEndpointAddresses(api: Self.api, realtime: Self.realtime))
    _ = try await client.machines(token: "t")
    #expect(
      seen.values == [
        "https://cloud.codevisor.dev/.well-known/codevisor",
        "https://api.codevisor.dev/api/machines",
      ])
  }

  @Test("An unreachable api address is an error like an unreachable cloud, with no retry elsewhere")
  func clientDoesNotFallBack() async throws {
    let directory = Self.directory()
    directory.record(CloudEndpointAddresses(api: Self.api, realtime: Self.realtime), for: Self.server)
    _ = directory.claimRefresh(for: Self.server)
    let seen = EndpointRequestLog()
    let client = CloudAccountClient(baseURL: Self.server, endpoints: directory) { request in
      seen.append(request.url!.absoluteString)
      throw URLError(.cannotFindHost)
    }

    await #expect(throws: URLError.self) { _ = try await client.machines(token: "t") }
    #expect(seen.values == ["https://api.codevisor.dev/api/machines"])
  }

  @Test("The hub connects to the realtime address and refreshes discovery while it reconnects")
  func hubUsesRealtime() async throws {
    let directory = Self.directory()
    directory.record(CloudEndpointAddresses(api: Self.api, realtime: Self.realtime), for: Self.server)
    let discovered = TestSignal()
    let scripted = ScriptedCloudHub()
    let transport = FakeWebSocketTransport { _ in scripted.socket }
    let hub = CloudHubConnection(
      serverURL: Self.server,
      credentialStore: InMemoryCloudCredentialStore(token: "t"),
      webSocketTransport: transport,
      endpoints: directory,
      discoverEndpoints: { discovered.signal() },
      readyTimeout: .seconds(2),
      sleep: TestClock().sleep,
      reconnectDelay: { _ in .seconds(1) }
    )

    try await hub.waitUntilReady()
    await discovered.wait()
    #expect(transport.requests.first?.absoluteString == "wss://realtime.codevisor.dev/connect?token=t")
    #expect(!directory.claimRefresh(for: Self.server))
    await hub.shutdown()
  }
}

private final class EndpointRequestLog: @unchecked Sendable {
  private let lock = NSLock()
  private var recorded: [String] = []

  func append(_ value: String) { lock.withLock { recorded.append(value) } }

  var values: [String] { lock.withLock { recorded } }
}
