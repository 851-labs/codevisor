import Foundation

public struct FeedExcerpt: Equatable, Sendable {
  static let characterLimit = 600
  static let lineLimit = 12
  private static let slack = 120

  public let text: String

  public init?(_ whole: String) {
    let lines = whole.split(separator: "\n", maxSplits: Self.lineLimit, omittingEmptySubsequences: false)
    let fitsLines = lines.count <= Self.lineLimit
    guard !fitsLines || whole.count > Self.characterLimit + Self.slack else { return nil }

    let shownLines = lines.prefix(Self.lineLimit).joined(separator: "\n")
    text = Self.cut(shownLines).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
  }

  private static func cut(_ text: String) -> String {
    guard text.count > characterLimit else { return text }

    let start = text.prefix(characterLimit)
    guard let space = start.lastIndex(where: \.isWhitespace) else { return String(start) }

    return String(start[..<space])
  }
}
