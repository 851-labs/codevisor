import CodevisorCore

enum FeedEditorKey {
  case up
  case down
  case tab
  case escape
  case send
}

#if os(macOS)
  import AppKit

  extension FeedEditorKey {
    private static let modifiers: NSEvent.ModifierFlags = [.shift, .control, .option, .command]

    init?(_ event: NSEvent) {
      let held = event.modifierFlags.intersection(Self.modifiers)
      if event.keyCode == 36 || event.keyCode == 76 {
        guard Self.sends(held) else { return nil }
        self = .send
        return
      }
      guard held.isEmpty, let key = Self.unmodified[event.keyCode] else { return nil }
      self = key
    }

    private static let unmodified: [UInt16: FeedEditorKey] = [126: .up, 125: .down, 48: .tab, 53: .escape]

    private static func sends(_ held: NSEvent.ModifierFlags) -> Bool {
      ComposerReturnAction(
        shift: held.contains(.shift), option: held.contains(.option), command: held.contains(.command)
      ) != .insertNewline
    }
  }
#endif
