import Foundation

public enum FeedMention {
  private static let pattern = try? NSRegularExpression(
    pattern: #"(?<![\p{L}\p{N}_/@.])@([\p{L}\p{N}][\p{L}\p{N}_-]*)"#)
  private static let typedPattern = try? NSRegularExpression(
    pattern: #"(?<![\p{L}\p{N}_/@.])@([\p{L}\p{N}_-]*)$"#)

  public static func ranges(in text: String) -> [Range<String.Index>] {
    let whole = NSRange(text.startIndex..., in: text)
    return (pattern?.matches(in: text, range: whole) ?? []).compactMap { Range($0.range, in: text) }
  }

  public static func handles(in text: String) -> Set<String> {
    Set(ranges(in: text).map { handle(of: text[$0]) })
  }

  public static func handle(of mention: Substring) -> String {
    mention.dropFirst().lowercased()
  }

  static func matches(_ person: ServerFeedPerson, typed: String) -> Bool {
    let handle = person.handle.lowercased()
    let words = "\(handle) \(person.name.lowercased())".split { !$0.isLetter && !$0.isNumber }
    return handle.hasPrefix(typed) || words.contains { $0.hasPrefix(typed) }
  }

  static func typed(in text: String, before caret: Int) -> NSRange? {
    let length = min(caret, (text as NSString).length)
    return typedPattern?.firstMatch(in: text, range: NSRange(location: 0, length: length))?.range
  }
}
