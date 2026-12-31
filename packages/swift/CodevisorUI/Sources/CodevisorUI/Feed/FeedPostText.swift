import CodevisorCore
import SwiftUI

struct FeedPostText: View {
  let post: ServerFeedPost
  var isShortened = false
  var openPost: (() -> Void)?
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.openChat) private var openChat

  var body: some View {
    let excerpt = isShortened ? FeedExcerpt(post.text) : nil
    VStack(alignment: .leading, spacing: 4) {
      FeedSelectableText(text: styled(excerpt?.text ?? post.text), click: openPost, follow: follow)
      if excerpt != nil, let openPost {
        Button("Show more", action: openPost)
          .buttonStyle(.plain)
          .foregroundStyle(.tint)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func styled(_ text: String) -> AttributedString {
    let resolver = FeedPersonResolver(environment: environment)
    let openable = post.mentions.filter { resolver.chat(of: $0) != nil }
    return FeedTextStyle.attributed(text, mentioning: post.mentions, linking: openable)
  }

  private func follow(_ url: URL) -> Bool {
    guard let handle = FeedTextStyle.handle(from: url) else { return false }

    let person = post.mentions.first { $0.handle.lowercased() == handle }
    if let person, let chat = FeedPersonResolver(environment: environment).chat(of: person) {
      Task { await openChat?(chat) }
    }
    return true
  }
}
