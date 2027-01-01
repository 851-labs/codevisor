import CodevisorCore
import SwiftUI

struct FeedComposeSheet: View {
  private static let minimumHeight: CGFloat = 96

  let close: () -> Void
  let posted: (ServerFeedPost) -> Void
  @State private var editor: FeedEditor
  @State private var asksToDiscard = false

  init(editor: FeedEditor, close: @escaping () -> Void, posted: @escaping (ServerFeedPost) -> Void) {
    _editor = State(initialValue: editor)
    self.close = close
    self.posted = posted
  }

  private var draft: FeedDraft { editor.draft }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let answered = draft.replyTo { FeedAnsweredPost(post: answered) }
      HStack(alignment: .top, spacing: FeedLayout.composeGutter) {
        FeedAvatar(person: .user, size: FeedLayout.composeAvatarSize)
        FeedComposer(editor: editor, prompt: prompt)
      }
      .frame(minHeight: Self.minimumHeight, alignment: .top)
    }
    .contentShape(.rect)
    .onTapGesture { editor.view?.focus() }
    .modifier(
      FeedComposeChrome(
        title: title, editor: editor, asksToDiscard: $asksToDiscard, post: post, cancel: cancel, discard: discard)
    )
    .onAppear {
      editor.post = post
      editor.cancel = cancel
    }
  }

  private var title: String { draft.replyTo == nil ? "New Post" : "Reply" }

  private var prompt: String { draft.replyTo == nil ? "Post an update" : "Post your reply" }

  private func post() {
    Task {
      guard let post = await draft.post() else { return }

      close()
      posted(post)
    }
  }

  private func cancel() {
    guard !draft.isPosting else { return }

    if draft.isEmpty { discard() } else { asksToDiscard = true }
  }

  private func discard() {
    draft.discard()
    close()
  }
}
