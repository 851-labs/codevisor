import Foundation

enum DictationText {
  private static let endings: Set<Character> = [".", ",", ";", ":", "!", "?", "…", "。", "、", "，", "．", "！", "？", "：", "；"]
  private static let closings: Set<Character> = [")", "]", "}", "”", "’", "»", "」", "』", "%"]

  static func joined(_ left: String, _ right: String) -> String {
    let before = left.trimmed(.end)
    var after = right.trimmed(.both)
    if before.last.map(endings.contains) ?? true {
      after = String(after.drop { endings.contains($0) || $0.isWhitespace })
    }
    guard let last = before.last else { return after }
    guard let first = after.first else { return before }
    return before + space(last, first) + after
  }

  private static func space(_ last: Character, _ first: Character) -> String {
    if endings.contains(first) || closings.contains(first) { return "" }
    return isWrittenWithoutSpaces(last) || isWrittenWithoutSpaces(first) ? "" : " "
  }

  private static func isWrittenWithoutSpaces(_ character: Character) -> Bool {
    guard let scalar = character.unicodeScalars.first?.value else { return false }
    return switch scalar {
    case 0x0E00...0x0EFF, 0x1000...0x109F, 0x1780...0x17FF: true
    case 0x3000...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0xFF00...0xFF65: true
    default: false
    }
  }
}

extension String {
  fileprivate enum Edge { case end, both }

  fileprivate func trimmed(_ edge: Edge) -> String {
    let end = lastIndex { !$0.isWhitespace }.map(index(after:)) ?? startIndex
    let kept = self[..<end]
    return String(edge == .end ? kept : kept.drop(while: \.isWhitespace))
  }
}
