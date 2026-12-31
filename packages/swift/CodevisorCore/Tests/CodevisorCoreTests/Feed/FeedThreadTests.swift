import Testing

@testable import CodevisorCore

@Suite("Feed thread")
struct FeedThreadTests {
  @Test("A reply names who it answers only when that post isn't the first one or right above it")
  func namesWhoItAnswers() {
    let builder = ServerFeedPerson.agent("builder")
    let question = ServerFeedPost.fixture("question", replyTo: "root", by: .user, at: "2026-01-01T02")
    let answer = ServerFeedPost.fixture("answer", replyTo: "question", by: builder, at: "2026-01-01T03")
    let later = ServerFeedPost.fixture("later", replyTo: "question", by: builder, at: "2026-01-01T04")
    let thread = FeedThread(
      root: .fixture("root", by: builder, at: "2026-01-01T01"), replies: [question, answer, later])

    #expect(thread.answered(by: question, listedIn: thread.replies) == nil)
    #expect(thread.answered(by: answer, listedIn: thread.replies) == nil)
    #expect(thread.answered(by: later, listedIn: thread.replies) == question)
    #expect(thread.answered(by: answer, listedIn: [answer, later]) == question)
  }
}
