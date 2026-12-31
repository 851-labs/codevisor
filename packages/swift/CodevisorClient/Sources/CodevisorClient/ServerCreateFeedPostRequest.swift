public struct ServerCreateFeedPostRequest: Codable, Equatable, Sendable {
  public struct Media: Codable, Equatable, Sendable {
    public var fileId: String

    public init(fileId: String) {
      self.fileId = fileId
    }
  }

  public var id: String
  public var text: String
  public var replyToId: String?
  public var media: [Media]
  public var mentions: [ServerFeedPerson]

  public init(
    id: String, text: String, replyToId: String? = nil, media: [Media] = [], mentions: [ServerFeedPerson] = []
  ) {
    self.id = id
    self.text = text
    self.replyToId = replyToId
    self.media = media
    self.mentions = mentions
  }
}

public struct ServerCreatedFeedPost: Codable, Equatable, Sendable {
  public var post: ServerFeedPost
  public var pinged: [String]
  public var unknownMentions: [String]

  public init(post: ServerFeedPost, pinged: [String] = [], unknownMentions: [String] = []) {
    self.post = post
    self.pinged = pinged
    self.unknownMentions = unknownMentions
  }
}

struct ServerLikeFeedPostRequest: Codable {
  var liked: Bool
}
