import Foundation

public struct TranscriptLiveTurn: Hashable, Sendable {
  public let projectedID: UUID
  public let itemID: UUID

  public init(projectedID: UUID, itemID: UUID) {
    self.projectedID = projectedID
    self.itemID = itemID
  }

  func standsIn(for projected: TranscriptLiveTurn) -> Bool {
    projectedID == projected.projectedID || itemID == projected.itemID
  }
}
