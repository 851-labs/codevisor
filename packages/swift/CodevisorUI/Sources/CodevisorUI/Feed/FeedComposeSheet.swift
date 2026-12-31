import CodevisorCore
import SwiftUI

struct FeedComposeSheet: View {
  let draft: FeedDraft
  let posted: (ServerFeedPost) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let answered = draft.replyTo { FeedAnsweredPost(post: answered) }
      HStack(alignment: .top, spacing: FeedLayout.gutter) {
        FeedAvatar(person: .user, size: FeedLayout.avatarSize)
        FeedComposer(draft: draft, prompt: prompt, post: post)
      }
    }
    .modifier(FeedComposeChrome(title: title, draft: draft, post: post, cancel: { dismiss() }))
  }

  private var title: String { draft.replyTo == nil ? "New Post" : "Reply" }

  private var prompt: String {
    draft.replyTo == nil ? "Post an update, or @mention an agent" : "Post your reply"
  }

  private func post() {
    Task {
      guard let post = await draft.post() else { return }

      dismiss()
      posted(post)
    }
  }
}
