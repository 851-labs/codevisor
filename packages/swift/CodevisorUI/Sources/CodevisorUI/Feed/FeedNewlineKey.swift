import SwiftUI

struct FeedNewlineKey: ViewModifier {
  func body(content: Content) -> some View {
    content.onKeyPress(keys: [.return]) { $0.modifiers.contains(.shift) ? insertNewline() : .ignored }
  }

  private func insertNewline() -> KeyPress.Result {
    #if os(macOS)
      guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView, !editor.hasMarkedText() else {
        return .ignored
      }

      editor.insertNewlineIgnoringFieldEditor(nil)
      return .handled
    #else
      .ignored
    #endif
  }
}
