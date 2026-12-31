import SwiftUI

struct FeedReturnKey: ViewModifier {
  let post: () -> Void

  #if os(macOS)
    func body(content: Content) -> some View {
      content
        .onKeyPress(keys: [.return]) { $0.modifiers.contains(.shift) ? insertNewline() : .ignored }
        .onSubmit(post)
    }

    private func insertNewline() -> KeyPress.Result {
      guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView, !editor.hasMarkedText() else {
        return .ignored
      }

      editor.insertNewlineIgnoringFieldEditor(nil)
      return .handled
    }
  #else
    func body(content: Content) -> some View {
      content.onKeyPress(keys: [.return]) { $0.modifiers.contains(.shift) ? .ignored : postFromKeyboard() }
    }

    private func postFromKeyboard() -> KeyPress.Result {
      post()
      return .handled
    }
  #endif
}
