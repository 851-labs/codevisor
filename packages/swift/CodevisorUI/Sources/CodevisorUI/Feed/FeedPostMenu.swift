import CodevisorCore
import SwiftUI

struct FeedPostMenu: View {
  let post: ServerFeedPost
  let reply: () -> Void
  let delete: () -> Void
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.openChat) private var openChat

  var body: some View {
    let resolver = FeedPersonResolver(environment: environment)
    Button("Reply", systemImage: "bubble", action: reply)
    if let chat = resolver.chat(of: post.author) {
      Button("Open \(resolver.name(of: post.author))", systemImage: "arrow.up.forward.app") {
        Task { await openChat?(chat) }
      }
    }
    if !post.text.isEmpty {
      Button("Copy Text", systemImage: "doc.on.doc") { PlatformPasteboard.copy(post.text) }
    }
    Divider()
    Button("Delete Post…", systemImage: "trash", role: .destructive, action: delete)
  }
}
