import Testing

@testable import CodevisorCore

@Suite("Long feed posts")
struct FeedExcerptTests {
  @Test("A post an agent can write is shown whole")
  func shortPosts() {
    #expect(FeedExcerpt(String(repeating: "word ", count: 56)) == nil)
  }

  @Test("A long post is cut between words")
  func longText() throws {
    let excerpt = try #require(FeedExcerpt(String(repeating: "sentence ", count: 200)))

    #expect(excerpt.text.hasSuffix("sentence…"))
    #expect(excerpt.text.count <= FeedExcerpt.characterLimit + 1)
  }

  @Test("A post with many short lines is cut after a full line")
  func manyLines() throws {
    let lines = (1...40).map { "line \($0)" }

    let excerpt = try #require(FeedExcerpt(lines.joined(separator: "\n")))

    #expect(excerpt.text == lines.prefix(FeedExcerpt.lineLimit).joined(separator: "\n") + "…")
  }
}
