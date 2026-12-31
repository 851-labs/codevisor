import Foundation

public enum TranscriptActiveItemResolver {
  public static func resolve(
    projectedID: UUID,
    live: ConversationItem?,
    settled: [ConversationItem]
  ) -> ConversationItem? {
    if let live, live.id == projectedID { return live }
    return settled.last { $0.id == projectedID } ?? live
  }
}
