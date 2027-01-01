#if os(macOS)
  import AppKit
  import CodevisorCore
  import SwiftUI

  struct FeedComposeOverlay: NSViewRepresentable {
    @Binding var composing: FeedDraft?
    let posted: (ServerFeedPost) -> Void
    @Environment(AppEnvironment.self) private var environment

    func makeCoordinator() -> WindowOverlayPresenter { WindowOverlayPresenter() }

    func makeNSView(context: Context) -> NSView { NSView() }

    func updateNSView(_ view: NSView, context: Context) {
      guard let composing else { return context.coordinator.remove() }

      context.coordinator.present(in: view.window) {
        let editor = FeedEditor(draft: composing)
        let sheet = FeedComposeSheet(editor: editor, close: { self.composing = nil }, posted: posted)
        return FeedComposeOverlayView(editor: editor, content: sheet.environment(environment))
      }
    }

    static func dismantleNSView(_ view: NSView, coordinator: WindowOverlayPresenter) {
      coordinator.remove()
    }
  }

  private final class FeedComposeOverlayView: WindowOverlayView {
    private static let escape: UInt16 = 53

    private let editor: FeedEditor

    init(editor: FeedEditor, content: some View) {
      self.editor = editor
      super.init(content: content)
    }

    override func consume(_ event: NSEvent) -> Bool {
      if Self.isCloseCommand(event) || (event.keyCode == Self.escape && !editor.isFocused) {
        editor.cancel()
        return true
      }
      return !holdsFocus && !event.modifierFlags.contains(.command)
    }
  }
#endif
