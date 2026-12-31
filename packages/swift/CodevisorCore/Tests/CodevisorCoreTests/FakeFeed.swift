import Foundation

@testable import CodevisorCore

final class FakeFeed: @unchecked Sendable {
  private let lock = NSLock()
  private var pages: [String: ServerFeedPage] = [:]
  private var threads: [String: ServerFeedThread] = [:]
  private var storedPeople: [ServerFeedPerson] = []
  private var storedRequests: [ServerCreateFeedPostRequest] = []
  private var storedRefusal: String?

  var requests: [ServerCreateFeedPostRequest] { lock.withLock { storedRequests } }

  var people: [ServerFeedPerson] {
    get { lock.withLock { storedPeople } }
    set { lock.withLock { storedPeople = newValue } }
  }

  var refusal: String? {
    get { lock.withLock { storedRefusal } }
    set { lock.withLock { storedRefusal = newValue } }
  }

  func setPage(_ threads: [[ServerFeedPost]], before: String? = nil, next: String? = nil) {
    let page = ServerFeedPage(threads: threads.map(Self.thread), next: next)
    lock.withLock { pages[before ?? ""] = page }
  }

  func setThread(_ posts: [ServerFeedPost]) {
    lock.withLock { threads[posts[0].rootId] = Self.thread(posts) }
  }

  func page(before: String?) -> ServerFeedPage {
    lock.withLock { pages[before ?? ""] ?? ServerFeedPage(threads: []) }
  }

  func thread(containing postId: String) throws -> ServerFeedThread {
    let found = lock.withLock { threads.values.first { $0.posts.contains { $0.id == postId } } }
    guard let found else { throw CodevisorServerClientError.httpStatus(404, "") }

    return found
  }

  func record(_ request: ServerCreateFeedPostRequest) throws {
    try refuseIfTold()
    lock.withLock { storedRequests.append(request) }
  }

  func refuseIfTold() throws {
    if let refusal { throw CodevisorServerClientError.httpStatus(422, #"{"error":"\#(refusal)"}"#) }
  }

  private static func thread(_ posts: [ServerFeedPost]) -> ServerFeedThread {
    ServerFeedThread(rootId: posts[0].rootId, bumpedAt: posts[0].createdAt, posts: posts)
  }
}

extension SyncFakeServerClient {
  func feed(before: String?, limit: Int) async throws -> ServerFeedPage {
    feed.page(before: before)
  }

  func feedPeople() async throws -> [ServerFeedPerson] {
    feed.people
  }

  func feedThread(postId: String) async throws -> ServerFeedThread {
    try feed.thread(containing: postId)
  }

  func createFeedPost(_ request: ServerCreateFeedPostRequest) async throws -> ServerCreatedFeedPost {
    try feed.record(request)
    return ServerCreatedFeedPost(
      post: .fixture(request.id, replyTo: request.replyToId, by: .user, text: request.text, at: "2026-01-02"))
  }

  func setFeedPostLiked(id: String, _ liked: Bool) async throws -> ServerFeedPost {
    try feed.refuseIfTold()
    return .fixture(id, by: .user, at: "2026-01-02")
  }

  func deleteFeedPost(id: String) async throws {
    try feed.refuseIfTold()
  }
}

extension ServerFeedPost {
  static func fixture(
    _ id: String, in rootId: String? = nil, replyTo: String? = nil, by author: ServerFeedPerson,
    text: String = "Update", at createdAt: String
  ) -> ServerFeedPost {
    ServerFeedPost(
      id: id, rootId: rootId ?? replyTo ?? id, replyToId: replyTo, machineId: author.machineId ?? "server-local",
      author: author, text: text, createdAt: createdAt)
  }
}

extension ServerFeedPerson {
  static func agent(_ handle: String, on machineId: String = "server-local") -> ServerFeedPerson {
    ServerFeedPerson(kind: .agent, handle: handle, name: handle.capitalized, agentId: handle, machineId: machineId)
  }
}
