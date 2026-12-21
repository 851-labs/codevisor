import Foundation
import Testing

@testable import CodevisorClient

struct ProjectCloneRequestTests {
  @Test("A background clone returns the adopted project without submitting another clone")
  func adoptedProject() async throws {
    let transport = CloneTransport()
    let client = CodevisorServerClient(config: .init(requestTransport: transport))
    let project = try await client.createProjectFromGit(id: UUID(), url: "https://example.org/project.git", name: nil)
    #expect(project.id == "existing")
    #expect(await transport.starts == 1)
  }
}

private actor CloneTransport: ServerRequestTransport {
  private let cloneId = UUID()
  private(set) var starts = 0

  func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = try #require(request.url)
    let status: Int
    let body: String
    if request.httpMethod == "POST" {
      starts += 1
      #expect(url.query == "background=1")
      status = 202
      body = #"{"cloneId":"\#(cloneId.uuidString)"}"#
    } else {
      #expect(url.path == "/v1/projects/from-git/\(cloneId.uuidString)")
      status = 200
      body = #"{"id":"existing","name":"app","origin":"codevisor","createdAt":"2026-12-01","locations":[]}"#
    }
    let response = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
    return (Data(body.utf8), response)
  }
}
