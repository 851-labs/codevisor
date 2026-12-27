import Foundation

public struct ServerSessionStreamEnvelope: Equatable, Sendable {
  public var byteCount: Int = 1024
  public let cursor: Int
  public let createdAt: Date?
  public let event: ServerSessionStreamEvent

  public static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.cursor == rhs.cursor && lhs.event == rhs.event && lhs.createdAt == rhs.createdAt
  }

  public init(cursor: Int, event: ServerSessionStreamEvent, createdAt: Date? = nil) {
    self.createdAt = createdAt
    self.cursor = cursor
    self.event = event
  }
}
