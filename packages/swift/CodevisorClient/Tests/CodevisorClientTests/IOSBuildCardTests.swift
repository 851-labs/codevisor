import ACPKit
import Foundation
import Testing
import TranscriptKit

@testable import CodevisorClient

@Suite("iOS build cards")
struct IOSBuildCardTests {
  @Test("Live delivery and reloading a card-only turn show one download without a pending question")
  func liveAndHistory() throws {
    let build = """
      {"buildId":"65bbca17-1e91-4d78-a2c2-831b9e211249","title":"Beacon","version":"2","expiresAt":1822501920000,
       "marketingVersion":"1.0","iconPNGBase64":"iVBORw=="}
      """
    let event = #"{"sessionUpdate":"ios_build","build":\#(build)}"#
    let update = try JSONDecoder().decode(SessionUpdate.self, from: Data(event.utf8))
    let encoded = try JSONEncoder().encode(update)
    #expect(try JSONDecoder().decode(SessionUpdate.self, from: encoded) == update)
    var turn = AssistantTurn()
    TranscriptReducer.apply(update, to: &turn)
    TranscriptReducer.apply(update, to: &turn)

    let cards = turn.interactions.shownInTranscript
    #expect(cards.count == 1)
    let card = try #require(cards.first)
    #expect(!card.isPending)
    guard case let .iosBuild(app) = card.content else {
      Issue.record("Expected an iOS build")
      return
    }
    #expect(app.title == "Beacon")
    #expect(app.versionLabel == "1.0 (2)")
    #expect(app.iconPNGBase64 == "iVBORw==")

    let json = """
      {"id":"item-1","sessionId":"s1","sequence":0,"role":"assistant","text":"","isGenerating":false,
       "hasDetails":false,"iosBuilds":[\(build)],"revision":1,
       "createdAt":"2026-12-29T00:00:00.000Z","updatedAt":"2026-12-29T00:00:01.000Z"}
      """
    let item = try JSONDecoder().decode(ServerTranscriptItem.self, from: Data(json.utf8))
    let history = ServerTranscriptHistoryMapper.historyPage(
      from: ServerTranscriptPage(items: [item], hasMore: false, eventCursor: 1))
    guard case let .assistant(message) = history.conversation.first else {
      Issue.record("Missing build after reload")
      return
    }
    #expect(message.turn.interactions.shownInTranscript == cards)
  }

  @Test("Download opens the iOS installer for the build's manifest, not the web page")
  func opensInstaller() async throws {
    let transport = InstallTransport(response: #"{"url":"https://cloud.example/ios-install/abc123/install"}"#)
    let client = CodevisorServerClient(config: .init(requestTransport: transport))

    let installer = try await client.downloadIOSBuild(sessionId: UUID(), buildId: UUID())

    #expect(
      installer.absoluteString
        == "itms-services://?action=download-manifest&url=https%3A%2F%2Fcloud.example%2Fios-install%2Fabc123%2Fmanifest.plist"
    )
  }

  @Test("A build with no marketing version or artwork still shows its build number")
  func buildNumberOnly() throws {
    let json = #"{"buildId":"65bbca17-1e91-4d78-a2c2-831b9e211249","title":"Beacon","version":"42","expiresAt":1}"#
    let build = try JSONDecoder().decode(IOSBuild.self, from: Data(json.utf8))
    #expect(build.versionLabel == "Build 42")
    #expect(build.iconPNGBase64 == nil)
  }
}

private struct InstallTransport: ServerRequestTransport {
  let response: String

  func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    (
      Data(response.utf8),
      HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
    )
  }
}
