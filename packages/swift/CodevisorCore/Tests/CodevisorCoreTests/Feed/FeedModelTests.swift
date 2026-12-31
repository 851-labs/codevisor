import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Feed", .timeLimit(.minutes(1)))
struct FeedModelTests {
  private let studio = accountMachine("studio")
  private let localFake = SyncFakeServerClient(projects: [], sessions: [])
  private let studioFake = SyncFakeServerClient(projects: [], sessions: [])
  private let local = CodevisorMachine.local.id
  private let machines: MachineController
  private let provider: any CloudMachineProviding
  private let feed: FeedModel
  private let builder = ServerFeedPerson.agent("builder")
  private let remote = ServerFeedPerson.agent("remote", on: "server-studio")

  init() {
    let fakes = [CodevisorMachine.local.id: localFake, studio.id: studioFake]
    machines = MachineController(
      store: InMemoryStore(), projectList: ProjectListModel.fixture(),
      clientFactory: { fakes[$0.id] ?? SyncFakeServerClient(projects: [], sessions: []) })
    provider = signIn(machines, machines: [studio])
    machines.connection(for: CodevisorMachine.local.id).status = MachineStatus(
      isReachable: true, label: "Mac", serverId: "server-local")
    machines.connection(for: studio.id).status = MachineStatus(
      isReachable: true, label: "Studio", serverId: "server-studio")
    machines.markReady(for: studio.id)
    feed = FeedModel(machines: machines, preferences: ClientPreferences())
  }

  @Test("An agent's answer after you spoke brings a post back to the top; your own reply and agent chatter don't")
  func answersBringPostsBack() async {
    let old = ServerFeedPost.fixture("old", by: builder, at: "2026-01-01T01")
    let new = ServerFeedPost.fixture("new", by: builder, at: "2026-01-01T02")
    localFake.feed.setPage([[old], [new]])
    await feed.activate()

    await feed.receive(.post(.fixture("chatter", replyTo: "old", by: remote, at: "2026-01-01T03")), from: local)
    await feed.receive(.post(.fixture("question", replyTo: "old", by: .user, at: "2026-01-01T04")), from: local)
    #expect(feed.listedThreads().map(\.id) == ["new", "old"])

    await feed.receive(.post(.fixture("answer", replyTo: "old", by: builder, at: "2026-01-01T05")), from: local)
    #expect(feed.listedThreads().map(\.id) == ["old", "new"])
    #expect(feed.thread("old")?.replies.map(\.id) == ["chatter", "question", "answer"])
  }

  @Test("A picture or video that is still on its way counts as missing, not as refused")
  func mediaStillOnItsWay() async throws {
    localFake.feed.setPage([])
    studioFake.feed.setPage([])
    await feed.activate()

    await #expect(throws: FeedMediaMissing.self) {
      var answers = [404, 422]
      _ = try await feed.readMedia("clip") { _ in
        throw CodevisorServerClientError.httpStatus(answers.removeFirst(), "")
      }
    }
    await #expect(throws: CodevisorServerClientError.self) {
      _ = try await feed.readMedia("clip") { _ in throw CodevisorServerClientError.httpStatus(422, "") }
    }
  }

  @Test("A post every machine has is listed once, and stays while one of them still has it")
  func mergesMachines() async {
    let post = ServerFeedPost.fixture("shared", by: remote, at: "2026-01-01T01")
    localFake.feed.setPage([[post]])
    studioFake.feed.setPage([[post]])
    await feed.activate()
    #expect(feed.listedThreads().map(\.id) == ["shared"])

    localFake.feed.setPage([])
    await feed.machineConnected(local)
    #expect(feed.listedThreads().map(\.id) == ["shared"])

    studioFake.feed.setPage([])
    await feed.machineConnected(studio.id)
    #expect(feed.listedThreads().isEmpty)
  }

  @Test("Posts older than what one machine has listed wait until its next page is loaded")
  func pagesTogether() async {
    let newest = ServerFeedPost.fixture("newest", by: builder, at: "2026-01-01T09")
    let middle = ServerFeedPost.fixture("middle", by: remote, at: "2026-01-01T05")
    let oldest = ServerFeedPost.fixture("oldest", by: builder, at: "2026-01-01T01")
    localFake.feed.setPage([[newest]], next: newest.createdAt)
    localFake.feed.setPage([[middle], [oldest]], before: newest.createdAt)
    studioFake.feed.setPage([[newest], [oldest]])
    await feed.activate()

    #expect(feed.listedThreads().map(\.id) == ["newest"])
    #expect(feed.hasMore)

    await feed.loadMore()

    #expect(feed.listedThreads().map(\.id) == ["newest", "middle", "oldest"])
    #expect(!feed.hasMore)
  }

  @Test("After a long disconnection every post missed since is loaded, not just the first page")
  func catchesUp() async {
    let seen = ServerFeedPost.fixture("seen", by: builder, at: "2026-01-01T01")
    localFake.feed.setPage([[seen]])
    await feed.activate()

    let missed = ServerFeedPost.fixture("missed", by: builder, at: "2026-01-01T02")
    let latest = ServerFeedPost.fixture("latest", by: builder, at: "2026-01-01T03")
    localFake.feed.setPage([[latest]], next: latest.createdAt)
    localFake.feed.setPage([[missed]], before: latest.createdAt, next: missed.createdAt)
    localFake.feed.setPage([[seen]], before: missed.createdAt)
    await feed.machineConnected(local)

    #expect(feed.listedThreads().map(\.id) == ["latest", "missed", "seen"])
  }

  @Test("While you read further down, new posts wait and nothing moves")
  func newPostsWait() async throws {
    let old = ServerFeedPost.fixture("old", by: .user, at: "2026-01-01T01")
    let new = ServerFeedPost.fixture("new", by: builder, at: "2026-01-01T02")
    localFake.feed.setPage([[new], [old]])
    await feed.activate()
    let reading = try #require(feed.newestPostAt)

    await feed.receive(.post(.fixture("latest", by: builder, at: "2026-01-01T03")), from: local)
    await feed.receive(.post(.fixture("answer", replyTo: "old", by: builder, at: "2026-01-01T04")), from: local)

    #expect(feed.listedThreads(asOf: reading).map(\.id) == ["new", "old"])
    #expect(feed.waitingThreads(since: reading) == 2)
    #expect(feed.listedThreads().map(\.id) == ["old", "latest", "new"])
  }

  @Test("A reply to a post this device hasn't loaded brings the whole thread")
  func loadsMissingThreads() async {
    await feed.activate()
    let root = ServerFeedPost.fixture("root", by: builder, at: "2026-01-01T01")
    let reply = ServerFeedPost.fixture("reply", replyTo: "root", by: .user, at: "2026-01-01T02")
    localFake.feed.setThread([root, reply])

    await feed.receive(.post(reply), from: local)

    #expect(feed.thread("root")?.replies.map(\.id) == ["reply"])
  }

  @Test("A like the machine refuses is taken back, and an older one that arrives late changes nothing")
  func likes() async throws {
    localFake.feed.setPage([[.fixture("post", by: builder, at: "2026-01-01T01")]])
    await feed.activate()

    await feed.receive(.like(.init(postId: "post", by: remote, liked: false, at: "2026-01-01T03")), from: local)
    await feed.receive(.like(.init(postId: "post", by: remote, liked: true, at: "2026-01-01T02")), from: studio.id)
    #expect(feed.thread("post")?.root.likes == [])

    await feed.setLiked(true, try #require(feed.thread("post")?.root))
    #expect(feed.thread("post")?.root.likes == [.user])

    localFake.feed.refusal = "No"
    await feed.setLiked(false, try #require(feed.thread("post")?.root))
    #expect(feed.thread("post")?.root.likes == [.user])
  }

  @Test("A reply goes to the machine its agent runs on, and a new post to this computer")
  func picksTheMachine() async throws {
    let post = ServerFeedPost.fixture("post", by: remote, at: "2026-01-01T01")
    localFake.feed.setPage([[post]])
    studioFake.feed.setPage([[post]])
    await feed.activate()

    let reply = feed.draft(replyingTo: post)
    reply.text = "Nice"
    #expect(await reply.post() != nil)
    let own = feed.draft()
    own.text = "Hello"
    #expect(await own.post() != nil)

    #expect(studioFake.feed.requests.map(\.replyToId) == ["post"])
    #expect(localFake.feed.requests.map(\.text) == ["Hello"])
  }
}
