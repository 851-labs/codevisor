import Foundation
import Testing
@testable import CodevisorCloud

@Suite("Connected agents requests")
struct CloudConnectedAgentsClientTests {
  private let base = URL(string: "https://cloud.example")!

  private func respond(_ url: URL, status: Int = 200, body: String = "") throws -> (Data, HTTPURLResponse) {
    (Data(body.utf8), try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)))
  }

  private func clientAnsweringDiscoveryApart(
    _ handle: @escaping @Sendable (URLRequest) throws -> (Data, HTTPURLResponse)
  ) -> CloudAccountClient {
    CloudAccountClient(baseURL: base, endpoints: CloudEndpointsTests.directory()) { [self] request in
      let url = try #require(request.url)
      if url.path == "/.well-known/codevisor" { return try respond(url, status: 404) }
      return try handle(request)
    }
  }

  @Test("Lists the account's connected agents with their connection time and the MCP URL")
  func list() async throws {
    let api = clientAnsweringDiscoveryApart { request in
      let url = try #require(request.url)
      #expect(url.path == "/api/connected-agents")
      #expect(request.httpMethod == "GET")
      #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer session")
      return try respond(
        url,
        body: """
          {"apps":[{"clientId":"c-1","name":"Claude","connectedAt":"2026-12-01T10:00:00.000Z"},\
          {"clientId":"c-2","name":"An app","connectedAt":null}],\
          "mcpUrl":"https://cloud.example/mcp"}
          """)
    }
    let listing = try await api.connectedAgents(token: "session")
    let apps = listing.apps
    #expect(listing.mcpURL == "https://cloud.example/mcp")
    #expect(apps.map(\.name) == ["Claude", "An app"])
    #expect(apps[0].connectedDate == Date(timeIntervalSince1970: 1_796_119_200))
    #expect(apps[1].connectedDate == nil)
  }

  @Test("Leaves out the MCP URL for an account that can't use it")
  func noMcpURL() async throws {
    let api = clientAnsweringDiscoveryApart { request in
      try respond(try #require(request.url), body: "{\"apps\":[]}")
    }
    let listing = try await api.connectedAgents(token: "session")
    #expect(listing == CloudConnectedAgents(apps: []))
  }

  @Test("Disconnects an app by its client id, escaped into one path segment")
  func disconnect() async throws {
    let api = clientAnsweringDiscoveryApart { request in
      let url = try #require(request.url)
      #expect(request.httpMethod == "DELETE")
      #expect(url.absoluteString == "https://cloud.example/api/connected-agents/a%2Fb")
      return try respond(url, status: 204)
    }
    try await api.disconnectAgent(clientId: "a/b", token: "session")
  }

  @Test("A failed disconnect is reported")
  func failedDisconnect() async throws {
    let api = clientAnsweringDiscoveryApart { request in
      try respond(try #require(request.url), status: 404, body: "{\"error\":\"not_found\"}")
    }
    await #expect(throws: CloudAccountClientError.httpStatus(404)) {
      try await api.disconnectAgent(clientId: "gone", token: "session")
    }
  }
}
