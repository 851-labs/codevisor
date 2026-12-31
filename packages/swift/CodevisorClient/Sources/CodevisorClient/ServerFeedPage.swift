public struct ServerFeedPage: Codable, Equatable, Sendable {
  public var threads: [ServerFeedThread]
  public var next: String?

  public init(threads: [ServerFeedThread], next: String? = nil) {
    self.threads = threads
    self.next = next
  }
}

public struct ServerFeedThread: Codable, Equatable, Sendable {
  public var rootId: String
  public var bumpedAt: String
  public var posts: [ServerFeedPost]

  public init(rootId: String, bumpedAt: String, posts: [ServerFeedPost]) {
    self.rootId = rootId
    self.bumpedAt = bumpedAt
    self.posts = posts
  }
}

struct ServerFeedPeople: Codable {
  var people: [ServerFeedPerson]
}
