import CodevisorCore
import SwiftUI

struct FeedPostHeader: View {
  let post: ServerFeedPost

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 5) {
      ViewThatFits(in: .horizontal) {
        FeedAuthor(person: post.author, showsHandle: !post.author.isUser)
        FeedAuthor(person: post.author, showsHandle: false)
      }
      .layoutPriority(1)
      Text("·")
        .foregroundStyle(.tertiary)
        .accessibilityHidden(true)
      FeedTimestamp(date: post.createdAt)
        .foregroundStyle(.secondary)
        .fixedSize()
      Spacer(minLength: 0)
    }
    .lineLimit(1)
  }
}

private struct FeedAuthor: View {
  let person: ServerFeedPerson
  let showsHandle: Bool

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 5) {
      FeedPersonName(person: person)
        .font(.body.weight(.semibold))
      if showsHandle {
        Text("@\(person.handle)")
          .foregroundStyle(.secondary)
      }
    }
  }
}
