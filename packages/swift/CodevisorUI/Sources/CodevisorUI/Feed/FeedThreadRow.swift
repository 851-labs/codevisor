import CodevisorCore
import SwiftUI

struct FeedThreadRow: View {
  private static let shownReplies = 2

  let thread: FeedThread
  let open: () -> Void
  let reply: (ServerFeedPost) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      FeedPostRow(
        post: thread.root, replies: thread.replies.count, continuesBelow: !thread.replies.isEmpty,
        open: open, reply: { reply(thread.root) })
      if hiddenReplies > 0 { FeedMoreReplies(count: hiddenReplies, open: open) }
      ForEach(shown) { post in
        FeedPostRow(
          post: post, answering: thread.answered(by: post, listedIn: shown), continuesBelow: post.id != shown.last?.id,
          open: open, reply: { reply(post) })
      }
    }
    .contentShape(.rect)
    .onTapGesture(perform: open)
  }

  private var shown: [ServerFeedPost] { thread.replies.suffix(Self.shownReplies) }

  private var hiddenReplies: Int { thread.replies.count - shown.count }
}

private struct FeedMoreReplies: View {
  let count: Int
  let open: () -> Void

  var body: some View {
    HStack(spacing: FeedLayout.gutter) {
      FeedThreadLine()
        .padding(.top, -4)
        .frame(width: FeedLayout.avatarSize)
      Button("Show \(count) more \(count == 1 ? "reply" : "replies")", action: open)
        .buttonStyle(.plain)
        .font(.subheadline)
        .foregroundStyle(.tint)
        .padding(.top, 2)
        .padding(.bottom, 14)
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}
