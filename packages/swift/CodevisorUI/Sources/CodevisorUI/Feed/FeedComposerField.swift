import CodevisorCore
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
            .font(FeedEditorFont.swiftUI)
            .foregroundStyle(.placeholder)
            .accessibilityHidden(true)
        }
      }
  }
}

#if os(macOS)
  private struct FeedEditorRepresentable: NSViewRepresentable {
    let editor: FeedEditor
    let text: String
    let prompt: String
    let isPosting: Bool

    func makeNSView(context: Context) -> FeedEditorView {
      let view = FeedEditorView.make(for: editor)
      view.setAccessibilityLabel(prompt)
      return view
    }

    func updateNSView(_ view: FeedEditorView, context: Context) {
      editor.showDraft()
      view.allowEditing(!isPosting)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: FeedEditorView, context: Context) -> CGSize? {
      guard let width = proposal.width, width.isFinite, width > 0 else { return nil }

      return CGSize(width: width, height: nsView.height(forWidth: width))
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
