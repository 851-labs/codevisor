import Foundation

enum FeedClock {
  private static let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

  static func now() -> String { Date().formatted(style) }
}
