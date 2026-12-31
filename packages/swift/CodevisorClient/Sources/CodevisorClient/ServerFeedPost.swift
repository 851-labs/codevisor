public struct ServerFeedPost: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var rootId: String
  public var replyToId: String?
  public var machineId: String
  public var author: ServerFeedPerson
  public var text: String
  public var media: [ServerFeedMedia]
  public var mentions: [ServerFeedPerson]
  public var likes: [ServerFeedPerson]
  public var createdAt: String

  public init(
    id: String, rootId: String, replyToId: String? = nil, machineId: String, author: ServerFeedPerson,
    text: String, media: [ServerFeedMedia] = [], mentions: [ServerFeedPerson] = [],
    likes: [ServerFeedPerson] = [], createdAt: String
  ) {
    self.id = id
    self.rootId = rootId
    self.replyToId = replyToId
    self.machineId = machineId
    self.author = author
    self.text = text
    self.media = media
    self.mentions = mentions
    self.likes = likes
    self.createdAt = createdAt
  }

  public var isRoot: Bool { id == rootId }
}

public struct ServerFeedMedia: Codable, Hashable, Identifiable, Sendable {
  public var fileId: String
  public var name: String
  public var mimeType: String
  public var sizeBytes: Int
  public var sha256: String

  public init(fileId: String, name: String, mimeType: String, sizeBytes: Int, sha256: String) {
    self.fileId = fileId
    self.name = name
    self.mimeType = mimeType
    self.sizeBytes = sizeBytes
    self.sha256 = sha256
  }

  public var id: String { fileId }
}
