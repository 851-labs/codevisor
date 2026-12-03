import Foundation
import Testing
@testable import CodevisorCloud

@Suite("Connected apps requests")
struct CloudConnectedAppsClientTests {
  private let base = URL(string: "https://cloud.example")!

  private func respond(_ url: URL, status: Int = 200, body: String = "") throws -> (Data, HTTPURLResponse) {
    (Data(body.utf8), try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)))
  }

  @Test("Lists the account's connected apps with their connection time")
  func list() async throws {
    let client = CloudAccountClient(baseURL: base) { request in
      let url = try #require(request.url)
      #expect(url.path == "/api/connected-apps")
      #expect(request.httpMethod == "GET")
      #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer session")
      return try respond(
        url,
        body: """
          {"apps":[{"clientId":"c-1","name":"Claude","connectedAt":"2026-12-01T10:00:00.000Z"},\
          {"clientId":"c-2","name":"An app","connectedAt":null}]}
          """)
    }
    let apps = try await client.connectedApps(token: "session")
    #expect(apps.map(\.name) == ["Claude", "An app"])
    #expect(apps[0].connectedDate == Date(timeIntervalSince1970: 1_796_119_200))
    #expect(apps[1].connectedDate == nil)
  }

  @Test("Disconnects an app by its client id, escaped into one path segment")
  func disconnect() async throws {
    let client = CloudAccountClient(baseURL: base) { request in
      let url = try #require(request.url)
      #expect(request.httpMethod == "DELETE")
      #expect(url.absoluteString == "https://cloud.example/api/connected-apps/a%2Fb")
      return try respond(url, status: 204)
    }
    try await client.disconnectApp(clientId: "a/b", token: "session")
  }

  @Test("A failed disconnect is reported")
  func failedDisconnect() async throws {
    let client = CloudAccountClient(baseURL: base) { request in
      try respond(try #require(request.url), status: 404, body: "{\"error\":\"not_found\"}")
    }
    await #expect(throws: CloudAccountClientError.httpStatus(404)) {
      try await client.disconnectApp(clientId: "gone", token: "session")
    }
  }
}
