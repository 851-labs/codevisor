public struct FeedThread: Identifiable, Equatable, Sendable {
  public let root: ServerFeedPost
  public let replies: [ServerFeedPost]

  public init(root: ServerFeedPost, replies: [ServerFeedPost] = []) {
    self.root = root
    self.replies = replies
  }

  public var id: String { root.id }

  public var posts: [ServerFeedPost] { [root] + replies }

  public var bumpedAt: String { answer?.createdAt ?? root.createdAt }

  public var newsAt: String? { answer?.createdAt ?? (root.author.isUser ? nil : root.createdAt) }

  func asOf(_ time: String) -> FeedThread? {
    guard root.createdAt <= time else { return nil }

    return FeedThread(root: root, replies: replies.filter { $0.createdAt <= time })
  }

  private func parent(of post: ServerFeedPost) -> ServerFeedPost? {
    posts.first { $0.id == post.replyToId }
  }

  public func answered(by post: ServerFeedPost, listedIn shown: [ServerFeedPost]) -> ServerFeedPost? {
    guard let answered = parent(of: post), answered.id != id else { return nil }

    let above = shown.prefix { $0.id != post.id }.last
    return answered.id == above?.id ? nil : answered
  }

  private var answer: ServerFeedPost? {
    guard let asked = posts.first(where: \.author.isUser) else { return nil }

    return replies.last { !$0.author.isUser && $0.createdAt > asked.createdAt }
  }
}
