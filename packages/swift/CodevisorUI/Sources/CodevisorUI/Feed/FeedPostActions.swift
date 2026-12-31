import CodevisorCore
import SwiftUI

struct FeedPostActions: View {
  let post: ServerFeedPost
  let replies: Int
  let reply: () -> Void
  @Environment(AppEnvironment.self) private var environment

  var body: some View {
    HStack(spacing: 0) {
      FeedActionButton(title: "Reply", systemImage: "bubble", count: replies, action: reply)
      FeedActionButton(
        title: isLiked ? "Unlike" : "Like", systemImage: isLiked ? "heart.fill" : "heart",
        count: post.likes.count, tint: isLiked ? .pink : nil, action: toggleLike
      )
      .help(likers)
      .sensoryFeedback(.selection, trigger: isLiked)
    }
  }

  private var isLiked: Bool { post.likes.contains(where: \.isUser) }

  private var likers: String {
    guard !post.likes.isEmpty else { return "Like" }

    let resolver = FeedPersonResolver(environment: environment)
    return "Liked by \(post.likes.map(resolver.name).formatted(.list(type: .and)))"
  }

  private func toggleLike() {
    let feed = environment.feed
    Task { await feed.setLiked(!isLiked, post) }
  }
}
