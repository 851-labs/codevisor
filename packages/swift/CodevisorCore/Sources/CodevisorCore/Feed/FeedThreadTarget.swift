public struct FeedThreadTarget: Hashable, Sendable {
  public let rootId: String

  public init(_ thread: FeedThread) {
    rootId = thread.id
  }
}
