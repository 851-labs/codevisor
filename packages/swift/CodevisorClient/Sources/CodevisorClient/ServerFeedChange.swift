public enum ServerFeedChange: Decodable, Equatable, Sendable {
  case post(ServerFeedPost)
  case like(ServerFeedLike)
  case deleted(postId: String)

  private enum CodingKeys: String, CodingKey {
    case type
    case post
    case like
    case postId
  }

  private enum Kind: String, Decodable {
    case post
    case like
    case deleted
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    switch try container.decode(Kind.self, forKey: .type) {
    case .post: self = .post(try container.decode(ServerFeedPost.self, forKey: .post))
    case .like: self = .like(try container.decode(ServerFeedLike.self, forKey: .like))
    case .deleted: self = .deleted(postId: try container.decode(String.self, forKey: .postId))
    }
  }
}

public struct ServerFeedLike: Codable, Equatable, Sendable {
  public var postId: String
  public var by: ServerFeedPerson
  public var liked: Bool
  public var at: String

  public init(postId: String, by: ServerFeedPerson, liked: Bool, at: String) {
    self.postId = postId
    self.by = by
    self.liked = liked
    self.at = at
  }
}

public struct ServerFeedChangeEvent: Decodable, Equatable, Sendable {
  public var change: ServerFeedChange

  public init(change: ServerFeedChange) {
    self.change = change
  }
}
