import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Feed composer", .timeLimit(.minutes(1)))
struct FeedDraftTests {
  private let fake = SyncFakeServerClient(projects: [], sessions: [])
  private let feed: FeedModel
  private let draft: FeedDraft

  init() async {
    let machines = MachineController(
      store: InMemoryStore(), projectList: ProjectListModel.fixture(), clientFactory: { [fake] _ in fake })
    feed = FeedModel(machines: machines, preferences: ClientPreferences())
    draft = feed.draft()
    fake.feed.people = [.user, .agent("release-notes"), .agent("deploy"), .agent("notes")]
    await feed.activate()
    await feed.loadPeople()
  }

  @Test("A post can hold 280 characters, and spaces around it don't count")
  func lengthLimit() {
    draft.text = "  \(String(repeating: "a", count: 280))\n"
    #expect(draft.charactersLeft == 0)
    #expect(draft.canPost)

    draft.text += "é"
    #expect(draft.charactersLeft == -2)
    #expect(!draft.canPost)

    draft.text = " \n"
    #expect(!draft.canPost)
  }

  @Test("Typing @ suggests people, best match first, and picking one completes the handle where you typed it")
  func mentions() async throws {
    draft.text = "Hi @not please"
    let caret = draft.text.index(draft.text.startIndex, offsetBy: 7)
    #expect(draft.suggestions(before: caret).map(\.handle) == ["notes", "release-notes"])
    #expect(draft.suggestions(before: draft.text.endIndex).isEmpty)

    let next = draft.mention(.agent("notes"), before: caret)
    #expect(draft.text == "Hi @notes  please")
    #expect(draft.text[..<next] == "Hi @notes ")

    await draft.post()
    #expect(fake.feed.requests.first?.mentions == [.agent("notes")])
  }

  @Test(
    "Suggestions match from the start of a word in the handle or name",
    arguments: [
      ("@release-n", ["release-notes"]), ("@note", ["notes", "release-notes"]), ("@ploy", []),
    ])
  func suggestionMatching(text: String, handles: [String]) {
    draft.text = text
    #expect(draft.suggestions(before: draft.text.endIndex).map(\.handle) == handles)
  }

  @Test("An email address isn't a mention", arguments: ["me@notes", "https://x.com/@notes", "a.@notes"])
  func notMentions(text: String) {
    #expect(FeedMention.handles(in: text).isEmpty)
  }

  @Test("A refused post keeps what you wrote and says why, and a sent one clears the composer")
  func refusals() async {
    draft.text = "Ship it"
    fake.feed.refusal = "Too long"
    #expect(await draft.post() == nil)
    #expect(draft.text == "Ship it")
    #expect(draft.failure == "Too long")

    fake.feed.refusal = nil
    #expect(await draft.post() != nil)
    #expect(draft.isEmpty)
    #expect(draft.failure == nil)
    #expect(feed.listedThreads().map(\.root.text) == ["Ship it"])
  }
}
