import Foundation

struct ControlSelection: Decodable, Sendable {
  let all: Bool?
  let text: String?
  let prefix: String?
  let suffix: String?
  let start: Int?
  let length: Int?
  let selectionType: String?

  func range(in textValue: String) throws -> NSRange {
    let count = textValue.utf16.count
    var range: NSRange
    if all == true {
      range = NSRange(location: 0, length: count)
    } else if let text {
      range = try match(text, in: textValue as NSString)
    } else if let start, let length {
      guard start >= 0, start <= count, length >= 0, length <= count - start else {
        throw MacHostFailure("The requested UTF-16 selection is outside the editable value.")
      }
      range = NSRange(location: start, length: length)
    } else {
      throw MacHostFailure("select_text requires all, text, or both start and length.")
    }
    switch selectionType ?? "text" {
    case "text", "range": break
    case "cursor_before": range.length = 0
    case "cursor_after": range.location = NSMaxRange(range); range.length = 0
    default: throw MacHostFailure("selectionType must be text, cursor_before, or cursor_after.")
    }
    let value = textValue as NSString
    for offset in [range.location, NSMaxRange(range)] where offset < count {
      guard value.rangeOfComposedCharacterSequence(at: offset).location == offset else {
        throw MacHostFailure("The range splits a character.")
      }
    }
    return range
  }

  private func match(_ needle: String, in value: NSString) throws -> NSRange {
    guard !needle.isEmpty else { throw MacHostFailure("The text to select cannot be empty.") }
    var start = 0
    var found: NSRange?
    while start < value.length {
      let search = NSRange(location: start, length: value.length - start)
      let hit = value.range(of: needle, options: [], range: search)
      guard hit.location != NSNotFound else { break }
      start = NSMaxRange(hit)
      if let prefix {
        let n = prefix.utf16.count
        guard hit.location >= n, value.substring(with: NSRange(location: hit.location - n, length: n)) == prefix else {
          continue
        }
      }
      if let suffix {
        let n = suffix.utf16.count
        guard n <= value.length - start, value.substring(with: NSRange(location: start, length: n)) == suffix else {
          continue
        }
      }
      guard found == nil else { throw MacHostFailure("More than one match. Add prefix or suffix context.") }
      found = hit
    }
    guard let found else { throw MacHostFailure("The requested text was not found.") }
    return found
  }
}
