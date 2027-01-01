import CodevisorClient
import Foundation
import Testing

actor FeedServerStub: ServerRequestTransport {
  static let refusal = "This machine is out of space."

  func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = try #require(request.url)
    let (status, body) = Self.answer(to: request, at: url.path)
    let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)
    return (Data(body.utf8), try #require(response))
  }

  private static func answer(to request: URLRequest, at path: String) -> (Int, String) {
    if request.httpMethod == "POST" { return (500, #"{"error":"\#(refusal)"}"#) }
    if path == "/v1/feed/people" {
      return (200, #"{"people":[{"kind":"agent","handle":"snow-lobby","name":"Snow Lobby","agentId":"a"}]}"#)
    }
    return (200, #"{"threads":[]}"#)
  }
}
