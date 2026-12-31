import CodevisorCore
import SwiftUI

struct FeedAnsweredPost: View {
  private static let shownLines = 4

  let post: ServerFeedPost

  var body: some View {
    HStack(alignment: .top, spacing: FeedLayout.gutter) {
      VStack(spacing: 4) {
        FeedAvatar(person: post.author, size: FeedLayout.avatarSize)
        FeedThreadLine()
      }
      VStack(alignment: .leading, spacing: 2) {
        FeedPostHeader(post: post)
        Text(summary)
          .foregroundStyle(.secondary)
          .lineLimit(Self.shownLines)
      }
      .padding(.bottom, 14)
    }
    .fixedSize(horizontal: false, vertical: true)
    .allowsHitTesting(false)
  }

  private var summary: String {
    post.text.isEmpty ? post.media.map(\.name).formatted() : post.text
  }
}
