import AppKit
import ApplicationServices

private let pasteLock = NSLock()

extension ControlInput {
  func paste() throws -> String {
    guard mode == "foreground", let text = args.text else {
      throw MacHostFailure("Pasting requires foreground delivery and plain text.")
    }
    guard pasteLock.try() else { throw MacHostFailure("Another paste is still in progress.") }
    defer { pasteLock.unlock() }
    try check()
    let app = AXUIElementCreateApplication(pid)
    guard let focus = Self.focused(app),
      ControlWindow.attribute(focus, kAXSubroleAttribute) as? String != "AXSecureTextField"
    else { throw MacHostFailure("No editable control is focused.") }
    let expected = Self.pastedValue(focus, text)
    let item = NSPasteboardItem()
    guard item.setString(text, forType: .string) else { throw MacHostFailure("Could not prepare the text.") }
    if let html = args.html { item.setString(html, forType: .html) }
    let board = NSPasteboard.general
    let generation = board.changeCount
    let saved = try Self.snapshot(board)
    try check()
    guard let current = Self.focused(app), CFEqual(current, focus), board.changeCount == generation else {
      throw MacHostFailure("Focus or clipboard contents changed before pasting.")
    }
    var written = board.clearContents()
    defer {
      if board.changeCount == written {
        board.clearContents()
        if !saved.isEmpty { board.writeObjects(saved) }
      }
    }
    guard board.changeCount == written, board.writeObjects([item]) else {
      throw MacHostFailure("Could not prepare the clipboard.")
    }
    written = board.changeCount
    try check()
    guard board.changeCount == written, let selected = Self.focused(app), CFEqual(selected, focus) else {
      throw MacHostFailure("Focus or clipboard contents changed before pasting.")
    }
    try keyPress("cmd+v", pid: pid)
    for _ in 0..<10 {
      Thread.sleep(forTimeInterval: 0.03)
      try Task.checkCancellation()
      if let expected, ControlWindow.attribute(focus, kAXValueAttribute) as? String == expected {
        return "pasteConfirmed"
      }
    }
    return "pasted"
  }

  private static func pastedValue(_ node: AXUIElement, _ text: String) -> String? {
    var range = CFRange(location: 0, length: 0)
    guard let before = ControlWindow.attribute(node, kAXValueAttribute) as? String,
      let raw = ControlWindow.attribute(node, kAXSelectedTextRangeAttribute),
      CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue, .cfRange, &range),
      range.location >= 0, range.location <= before.utf16.count, range.length >= 0,
      range.length <= before.utf16.count - range.location,
      let span = Range(NSRange(location: range.location, length: range.length), in: before)
    else { return nil }
    let next = before.replacingCharacters(in: span, with: text)
    return next == before ? nil : next
  }

  private static func focused(_ app: AXUIElement) -> AXUIElement? {
    guard let object = ControlWindow.attribute(app, kAXFocusedUIElementAttribute),
      CFGetTypeID(object) == AXUIElementGetTypeID()
    else { return nil }
    return (object as! AXUIElement)
  }

  private static func snapshot(_ board: NSPasteboard) throws -> [NSPasteboardItem] {
    try (board.pasteboardItems ?? []).map { item in
      let copy = NSPasteboardItem()
      for type in item.types {
        guard let data = item.data(forType: type), copy.setData(data, forType: type) else {
          throw MacHostFailure("Could not preserve the current clipboard. No paste was attempted.")
        }
      }
      return copy
    }
  }
}
