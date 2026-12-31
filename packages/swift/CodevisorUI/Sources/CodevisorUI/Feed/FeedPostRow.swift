import CodevisorCore
import SwiftUI

struct FeedPostRow: View {
  let post: ServerFeedPost
  var answering: ServerFeedPost?
  var replies = 0
  var continuesBelow = false
  var open: (() -> Void)?
  let reply: () -> Void
  @Environment(AppEnvironment.self) private var environment
  @State private var confirmsDeletion = false

  var body: some View {
    HStack(alignment: .top, spacing: FeedLayout.gutter) {
      VStack(spacing: 4) {
        FeedAvatar(person: post.author, size: FeedLayout.avatarSize)
        if continuesBelow { FeedThreadLine() }
      }
      VStack(alignment: .leading, spacing: 0) {
        FeedPostHeader(post: post)
        if let answering { FeedAnsweringLabel(post: answering) }
        if !post.text.isEmpty { FeedPostText(post: post, isShortened: open != nil, openPost: open).padding(.top, 2) }
        if !post.media.isEmpty { FeedMediaGrid(post: post).padding(.top, 8) }
        FeedPostActions(post: post, replies: replies, reply: reply)
          .padding(.top, 8)
      }
      .padding(.bottom, continuesBelow ? 14 : 0)
    }
    .contentShape(.rect)
    .contextMenu { FeedPostMenu(post: post, reply: reply, delete: { confirmsDeletion = true }) }
    .confirmationDialog("Delete this post?", isPresented: $confirmsDeletion, titleVisibility: .visible) {
      Button("Delete Post", role: .destructive, action: delete)
    } message: {
      Text(replies > 0 ? "Its replies are deleted too, on all your machines." : "It's removed from all your machines.")
    }
    .accessibilityElement(children: .contain)
  }

  private func delete() {
    let feed = environment.feed
    Task { await feed.delete(post) }
  }
}

private struct FeedAnsweringLabel: View {
  let post: ServerFeedPost

  var body: some View {
    Text("Replying to \(post.author.isUser ? "you" : "@\(post.author.handle)")")
      .font(.subheadline)
      .foregroundStyle(.secondary)
      .padding(.top, 1)
  }
}
