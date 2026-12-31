import CodevisorCore
import Foundation
import SwiftUI

enum FeedTextStyle {
  private static let scheme = "codevisor-feed"
  private static let links = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

  static func attributed(
    _ text: String, mentioning people: [ServerFeedPerson], linking openable: [ServerFeedPerson]
  ) -> AttributedString {
    var styled = AttributedString(text)
    for (range, url) in webLinks(in: text) {
      style(range, of: &styled) { $0.link = url }
    }

    let known = handles(of: people)
    let linked = handles(of: openable)
    for range in FeedMention.ranges(in: text) {
      let handle = FeedMention.handle(of: text[range])
      guard known.contains(handle) else { continue }

      let url = linked.contains(handle) ? URL(string: "\(scheme):\(handle)") : nil
      style(range, of: &styled) {
        $0.foregroundColor = .accentColor
        $0.link = url
      }
    }
    return styled
  }

  static func native(_ text: AttributedString) -> NSAttributedString {
    let native = NSMutableAttributedString(string: String(text.characters), attributes: plain)
    for run in text.runs {
      let range = NSRange(run.range, in: text)
      if run.foregroundColor != nil { native.addAttribute(.foregroundColor, value: accent, range: range) }
      if let link = run.link { native.addAttribute(.link, value: link, range: range) }
    }
    return native
  }

  #if os(macOS)
    private static let accent = NSColor.controlAccentColor
    private static var plain: [NSAttributedString.Key: Any] {
      [.font: NSFont.preferredFont(forTextStyle: .body), .foregroundColor: NSColor.labelColor]
    }
  #else
    private static let accent = UIColor.tintColor
    private static var plain: [NSAttributedString.Key: Any] {
      [.font: UIFont.preferredFont(forTextStyle: .body), .foregroundColor: UIColor.label]
    }
  #endif

  static func handle(from url: URL) -> String? {
    guard url.scheme == scheme else { return nil }

    return String(url.absoluteString.dropFirst(scheme.count + 1)).removingPercentEncoding
  }

  private static func handles(of people: [ServerFeedPerson]) -> Set<String> {
    Set(people.map { $0.handle.lowercased() })
  }

  private static func webLinks(in text: String) -> [(Range<String.Index>, URL)] {
    let whole = NSRange(text.startIndex..., in: text)
    return (links?.matches(in: text, range: whole) ?? []).compactMap { match in
      guard let url = match.url, let range = Range(match.range, in: text) else { return nil }

      return (range, url)
    }
  }

  private static func style(
    _ range: Range<String.Index>, of text: inout AttributedString, _ change: (inout AttributedSubstring) -> Void
  ) {
    guard let lower = AttributedString.Index(range.lowerBound, within: text),
      let upper = AttributedString.Index(range.upperBound, within: text)
    else { return }

    change(&text[lower..<upper])
  }
}
