import Foundation
import Testing

@testable import CodevisorClient

struct CapabilityRequestTests {
  @Test("Existing chats identify their pinned account even when agents share a checkout")
  func existingChat() async throws {
    let transport = CapabilityTransport()
    let client: any CodevisorServerClienting = CodevisorServerClient(config: .init(requestTransport: transport))
    let sessionId = UUID()
    _ = try await client.capabilities(
      cwd: "/work/project", harnessId: "claude-code", configSelections: ["model": "sonnet"], sessionId: sessionId
    )
    _ = try await client.capabilities(cwd: "/work/project", harnessId: "claude-code")
    let requests = await transport.requests
    let existing = try #require(requests.first)
    #expect(existing["sessionId"] == sessionId.uuidString)
    #expect(existing["cwd"] == "/work/project")
    #expect(existing["harnessId"] == "claude-code")
    #expect(existing["config.model"] == "sonnet")
    #expect(requests.count == 2)
    #expect(requests.last?["sessionId"] == nil)
  }
}

private actor CapabilityTransport: ServerRequestTransport {
  var requests: [[String: String]] = []

  func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = try #require(request.url)
    let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    requests.append(Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") }))
    let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
    return (Data(#"{"harnesses":[]}"#.utf8), response)
  }
}
