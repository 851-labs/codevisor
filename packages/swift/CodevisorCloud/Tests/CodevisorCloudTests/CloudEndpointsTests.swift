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

  @Test(
    "Uses the server address until discovery advertises others, and the server again when an address is unreachable")
  func directoryChoosesAddresses() {
    let directory = Self.directory()
    #expect(directory.baseURL(.api, for: Self.server) == Self.server)

    directory.record(CloudEndpointAddresses(api: Self.api, realtime: Self.realtime), for: Self.server)
    #expect(directory.baseURL(.api, for: Self.server) == Self.api)
    #expect(directory.baseURL(.realtime, for: Self.server) == Self.realtime)

    let now = Date()
    directory.markUnreachable(Self.realtime, now: now)
    #expect(directory.baseURL(.realtime, for: Self.server, now: now.addingTimeInterval(60)) == Self.server)
    #expect(directory.baseURL(.api, for: Self.server, now: now.addingTimeInterval(60)) == Self.api)
    #expect(directory.baseURL(.realtime, for: Self.server, now: now.addingTimeInterval(301)) == Self.realtime)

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

  @Test("An unreachable api address falls back to the server for this request and the next few minutes")
  func clientFallsBack() async throws {
    let directory = Self.directory()
    directory.record(CloudEndpointAddresses(api: Self.api, realtime: Self.realtime), for: Self.server)
    _ = directory.claimRefresh(for: Self.server)
    let seen = EndpointRequestLog()
    let client = CloudAccountClient(baseURL: Self.server, endpoints: directory) { request in
      seen.append(request.url!.absoluteString)
      if request.url!.host() == "api.codevisor.dev" { throw URLError(.cannotFindHost) }
      return Self.ok(request, Data(#"{"machines":[]}"#.utf8))
    }

    _ = try await client.machines(token: "t")
    _ = try await client.machines(token: "t")
    #expect(
      seen.values == [
        "https://api.codevisor.dev/api/machines",
        "https://cloud.codevisor.dev/api/machines",
        "https://cloud.codevisor.dev/api/machines",
      ])
  }

  @Test("A server error from the api address is the answer, not a reason to fall back")
  func serverErrorsDoNotFallBack() async throws {
    let directory = Self.directory()
    directory.record(CloudEndpointAddresses(api: Self.api, realtime: Self.realtime), for: Self.server)
    _ = directory.claimRefresh(for: Self.server)
    let seen = EndpointRequestLog()
    let client = CloudAccountClient(baseURL: Self.server, endpoints: directory) { request in
      seen.append(request.url!.absoluteString)
      let response = HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: nil)!
      return (Data(), response)
    }

    var failed = false

    do { _ = try await client.machines(token: "t") } catch { failed = true }

    #expect(failed)
    #expect(seen.values == ["https://api.codevisor.dev/api/machines"])
  }
}

private final class EndpointRequestLog: @unchecked Sendable {
  private let lock = NSLock()
  private var recorded: [String] = []

  func append(_ value: String) { lock.withLock { recorded.append(value) } }

  var values: [String] { lock.withLock { recorded } }
}
