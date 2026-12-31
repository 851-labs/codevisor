import CodevisorCore
import SwiftUI

struct FeedPostMenuArea: ViewModifier {
  let isActive: Bool
  let post: ServerFeedPost
  let reply: () -> Void
  let delete: () -> Void

  func body(content: Content) -> some View {
    if isActive {
      content
        .contentShape(.rect)
        .contextMenu { FeedPostMenu(post: post, reply: reply, delete: delete) }
    } else {
      content
    }
  }
}
