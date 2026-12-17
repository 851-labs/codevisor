import CodevisorCore
import Foundation
import Testing

@MainActor
struct WorkspaceInspectorMediaModelTests {
  @Test func revisitingMediaKeepsOlderItemsAndResetsForAnotherWorkspace() async {
    let model = WorkspaceInspectorMediaModel()
    let workspaceId = UUID()
    let client = CodevisorServerClient(config: .init(requestTransport: InspectorMediaPages()))

    await model.reload(.media, workspaceId: workspaceId, client: client)
    #expect(model.hasMoreMedia)
    await model.loadMoreMedia()
    await model.reload(.info, workspaceId: workspaceId, client: client)
    await model.reload(.media, workspaceId: workspaceId, client: client)
    #expect(model.media.map(\.id) == ["new", "shared", "older"])
    #expect(!model.hasMoreMedia)

    await model.reload(.info, workspaceId: UUID(), client: client)
    #expect(model.media.isEmpty)
    #expect(model.mediaPhase == .idle)
  }
}

private struct InspectorMediaPages: ServerRequestTransport {
  func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = try #require(request.url)
    let older = url.query?.contains("before=older") == true
    let ids = older ? ["shared", "older"] : ["new", "shared"]
    let page = ServerWorkspaceMediaPage(media: ids.map(item), nextBefore: older ? nil : "older")
    let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
    return (try JSONEncoder().encode(page), response)
  }

  private func item(_ id: String) -> ServerWorkspaceMedia {
    ServerWorkspaceMedia(
      attachment: .init(fileId: id, name: id, mimeType: "image/png", sizeBytes: 1, kind: .image),
      sessionId: UUID(), itemId: id, createdAt: "2026-12-17T00:00:00Z", source: .message)
  }
}
