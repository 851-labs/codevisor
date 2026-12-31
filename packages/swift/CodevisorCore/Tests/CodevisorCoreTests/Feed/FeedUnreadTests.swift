import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Unread posts in the feed", .timeLimit(.minutes(1)))
struct FeedUnreadTests {
  private let fake = SyncFakeServerClient(projects: [], sessions: [])
  private let preferences = ClientPreferences()
  private let local = CodevisorMachine.local.id
  private let feed: FeedModel
  private let builder = ServerFeedPerson.agent("builder")
  private let scout = ServerFeedPerson.agent("scout")

  init() {
    let fake = fake
    let machines = MachineController(
      store: InMemoryStore(), projectList: ProjectListModel.fixture(), clientFactory: { _ in fake })
    machines.connection(for: local).status = MachineStatus(
      isReachable: true, label: "Mac", serverId: "server-local")
    feed = FeedModel(machines: machines, preferences: preferences)
  }

  private func post(_ id: String, replyTo: String? = nil, by author: ServerFeedPerson, hour: Int) -> ServerFeedPost {
    .fixture(id, replyTo: replyTo, by: author, at: String(format: "2026-01-01T%02d", hour))
  }

  private func receive(_ post: ServerFeedPost) async {
    await feed.receive(.post(post), from: local)
  }

  private func visit(finding posts: [ServerFeedPost]) async {
    fake.feed.setPage(posts.map { [$0] })
    await feed.activate()
    feed.markSeen(whileReading: true)
    feed.leave()
  }

  @Test("The count is how many posts others brought to the top since you last looked")
  func counts() async {
    fake.feed.setPage([[post("second", by: builder, hour: 2)], [post("first", by: scout, hour: 1)]])
    await feed.activate()
    #expect(feed.unreadCount == 2)

    feed.markSeen(whileReading: true)
    #expect(feed.unreadCount == 0)

    await receive(post("own", by: .user, hour: 3))
    await receive(post("chatter", replyTo: "first", by: builder, hour: 4))
    #expect(feed.unreadCount == 0)

    await receive(post("answer", replyTo: "own", by: builder, hour: 5))
    await receive(post("another answer", replyTo: "own", by: scout, hour: 6))
    #expect(feed.unreadCount == 1)
  }

  @Test("The New line sits under what came since your last visit, and stays while you read")
  func newLine() async {
    await visit(finding: [post("old", by: builder, hour: 1)])
    await receive(post("new", by: builder, hour: 2))

    feed.markSeen(whileReading: false)
    #expect(feed.lastNewThread() == "new")

    await receive(post("while reading", by: scout, hour: 3))
    feed.markSeen(whileReading: true)
    #expect(feed.listedThreads().map(\.id) == ["while reading", "new", "old"])
    #expect(feed.lastNewThread() == "new")

    feed.leave()
    feed.markSeen(whileReading: true)
    #expect(feed.lastNewThread() == nil)
  }

  @Test("Coming back to more posts moves the New line up to them")
  func newLineMoves() async {
    await visit(finding: [post("old", by: builder, hour: 1)])
    await receive(post("read", by: builder, hour: 2))
    feed.markSeen(whileReading: false)

    await receive(post("while away", by: builder, hour: 3))
    feed.markSeen(whileReading: false)

    #expect(feed.lastNewThread() == "while away")
  }

  @Test("There's no New line on your first visit, or when only your own post is new")
  func noNewLine() async {
    fake.feed.setPage([[post("second", by: builder, hour: 2)], [post("first", by: .user, hour: 1)]])
    await feed.activate()
    feed.markSeen(whileReading: true)
    #expect(feed.lastNewThread() == nil)

    await receive(post("own", by: .user, hour: 3))
    feed.markSeen(whileReading: true)
    #expect(feed.lastNewThread() == nil)
  }

  @Test("While you read further down, an answer to an older post leaves the New line where it is")
  func newLineStaysWhileScrolled() async throws {
    await visit(finding: [post("question", by: .user, hour: 1)])
    await receive(post("new", by: builder, hour: 2))
    feed.markSeen(whileReading: false)
    let reading = try #require(feed.newestPostAt)

    await receive(post("answer", replyTo: "question", by: builder, hour: 3))

    #expect(feed.listedThreads(asOf: reading).map(\.id) == ["new", "question"])
    #expect(feed.lastNewThread(asOf: reading) == "new")
  }

  @Test("Reading one post leaves the others unread")
  func readsOneThread() async throws {
    await visit(finding: [post("old", by: builder, hour: 1)])
    await receive(post("first", by: builder, hour: 2))
    await receive(post("second", by: builder, hour: 3))

    feed.markSeen(try #require(feed.thread("second")))

    #expect(feed.unreadCount == 1)
  }

  @Test("After a restart every unread post is loaded, not just the first page")
  func loadsAllUnread() async {
    preferences.set("2026-01-01T01", forKey: FeedModel.lastSeenKey)
    let (seen, missed, latest) = (
      post("seen", by: builder, hour: 1), post("missed", by: builder, hour: 2), post("latest", by: builder, hour: 3)
    )
    fake.feed.setPage([[latest]], next: latest.createdAt)
    fake.feed.setPage([[missed]], before: latest.createdAt, next: missed.createdAt)
    fake.feed.setPage([[seen]], before: missed.createdAt, next: seen.createdAt)

    await feed.activate()

    #expect(feed.unreadCount == 2)
    #expect(feed.listedThreads().map(\.id) == ["latest", "missed", "seen"])
  }
}
