import CodevisorCore
import SwiftUI

struct FeedPostText: View {
  let post: ServerFeedPost
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.openChat) private var openChat

  var body: some View {
    Text(styled)
      .frame(maxWidth: .infinity, alignment: .leading)
      .fixedSize(horizontal: false, vertical: true)
      .environment(\.openURL, OpenURLAction(handler: open))
  }

  private var styled: AttributedString {
    let resolver = FeedPersonResolver(environment: environment)
    let openable = post.mentions.filter { resolver.chat(of: $0) != nil }
    return FeedTextStyle.attributed(post.text, mentioning: post.mentions, linking: openable)
  }

  private func open(_ url: URL) -> OpenURLAction.Result {
    guard let handle = FeedTextStyle.handle(from: url) else { return .systemAction }

    let person = post.mentions.first { $0.handle.lowercased() == handle }
    if let person, let chat = FeedPersonResolver(environment: environment).chat(of: person) {
      Task { await openChat?(chat) }
    }
    return .handled
  }
}
