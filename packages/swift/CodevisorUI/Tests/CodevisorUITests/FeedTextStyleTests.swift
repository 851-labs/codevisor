import CodevisorCore
import Foundation
import Testing

@testable import CodevisorUI

@Suite("Feed post text")
struct FeedTextStyleTests {
  private let builder = ServerFeedPerson(kind: .agent, handle: "Builder", name: "Builder", agentId: "a1")
  private let gone = ServerFeedPerson(kind: .agent, handle: "gone", name: "Gone", agentId: "a2")

  @Test("Web addresses and people you can open are links, and nothing else is")
  func links() {
    let text = "Hey @builder and @gone, see https://codevisor.dev and @nobody"

    let styled = FeedTextStyle.attributed(text, mentioning: [builder, gone], linking: [builder])

    let links = styled.runs.compactMap { run in
      run.link.map { (String(styled[run.range].characters), $0) }
    }
    #expect(links.map(\.0) == ["@builder", "https://codevisor.dev"])
    #expect(links.map { FeedTextStyle.handle(from: $0.1) } == ["builder", nil])
    #expect(String(styled.characters) == text)
  }
}
