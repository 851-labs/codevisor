import CodevisorCore
import StreamMarkdown
import SwiftUI

struct FeedComposerField: View {
  let editor: FeedEditor
  let prompt: String

  var body: some View {
    let draft = editor.draft
    FeedEditorRepresentable(editor: editor, text: draft.text, prompt: prompt, isPosting: draft.isPosting)
      .background(alignment: .topLeading) {
        if draft.text.isEmpty {
          Text(prompt)
            .foregroundStyle(.placeholder)
            .accessibilityHidden(true)
        }
      }
  }
}

#if os(macOS)
  private struct FeedEditorRepresentable: NSViewRepresentable {
    private static let maximumLines: CGFloat = 12

    let editor: FeedEditor
    let text: String
    let prompt: String
    let isPosting: Bool

    func makeNSView(context: Context) -> NSScrollView {
      let view = FeedEditorView.make(for: editor)
      view.setAccessibilityLabel(prompt)
      let scroll = NSScrollView()
      scroll.drawsBackground = false
      scroll.hasVerticalScroller = true
      scroll.autohidesScrollers = true
      scroll.verticalScrollElasticity = .none
      scroll.documentView = view
      return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
      editor.showDraft()
      editor.view?.allowEditing(!isPosting)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
      guard let width = proposal.width, width.isFinite, width > 0, let view = editor.view else { return nil }

      let tallest = BodyTextMetrics.lineHeight * Self.maximumLines
      return CGSize(width: width, height: min(view.height(forWidth: width), tallest))
    }
  }
#else
  private struct FeedEditorRepresentable: UIViewRepresentable {
    let editor: FeedEditor
    let text: String
    let prompt: String
    let isPosting: Bool

    func makeUIView(context: Context) -> FeedEditorView {
      let view = FeedEditorView.make(for: editor)
      view.accessibilityLabel = prompt
      return view
    }

    func updateUIView(_ view: FeedEditorView, context: Context) {
      editor.showDraft()
      view.allowEditing(!isPosting)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: FeedEditorView, context: Context) -> CGSize? {
      guard let width = proposal.width, width.isFinite, width > 0 else { return nil }

      return CGSize(width: width, height: uiView.height(forWidth: width))
    }
  }
#endif
