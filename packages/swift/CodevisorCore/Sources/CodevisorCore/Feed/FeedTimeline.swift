struct FeedTimeline: Equatable, Sendable {
  private struct Liker: Hashable {
    let postId: String
    let agentId: String?
    let machineId: String?
  }

  private(set) var posts: [String: ServerFeedPost] = [:]
  private var holders: [String: Set<String>] = [:]
  private var deleted: Set<String> = []
  private var likeTimes: [Liker: String] = [:]

  var threads: [FeedThread] {
    let replies = Dictionary(grouping: posts.values.filter { !$0.isRoot }, by: \.rootId)
    return posts.values.filter(\.isRoot).map { root in
      FeedThread(root: root, replies: (replies[root.id] ?? []).sorted(by: Self.isOlder))
    }
  }

  func machines(holding postId: String) -> Set<String> {
    holders[postId] ?? []
  }

  func postIds(heldBy machineId: String) -> Set<String> {
    Set(holders.filter { $0.value.contains(machineId) }.keys)
  }

  mutating func add(_ post: ServerFeedPost, from machineId: String) {
    guard !deleted.contains(post.id), !deleted.contains(post.rootId) else { return }

    posts[post.id] = post
    holders[post.id, default: []].insert(machineId)
  }

  mutating func apply(_ change: ServerFeedChange, from machineId: String) {
    switch change {
    case let .post(post): add(post, from: machineId)
    case let .like(like): apply(like)
    case let .deleted(postId): delete(postId)
    }
  }

  mutating func forget(_ postIds: Set<String>, heldBy machineId: String) {
    for id in postIds {
      holders[id]?.remove(machineId)
      if holders[id]?.isEmpty != false { drop(id) }
    }
  }

  private mutating func apply(_ like: ServerFeedLike) {
    let liker = Liker(postId: like.postId, agentId: like.by.agentId, machineId: like.by.machineId)
    guard like.at >= likeTimes[liker, default: ""] else { return }

    likeTimes[liker] = like.at
    posts[like.postId]?.likes.removeAll { $0.isSamePerson(as: like.by) }
    if like.liked { posts[like.postId]?.likes.append(like.by) }
  }

  private mutating func delete(_ postId: String) {
    deleted.insert(postId)
    for post in posts.values where post.id == postId || post.rootId == postId { drop(post.id) }
  }

  private mutating func drop(_ postId: String) {
    posts[postId] = nil
    holders[postId] = nil
  }

  private static func isOlder(_ left: ServerFeedPost, _ right: ServerFeedPost) -> Bool {
    (left.createdAt, left.id) < (right.createdAt, right.id)
  }
}
