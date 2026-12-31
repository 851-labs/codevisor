import CodevisorCore
import SwiftUI

struct FeedThreadPosts: View {
  let thread: FeedThread
  let reply: (ServerFeedPost) -> Void

  var body: some View {
    FeedPostRow(post: thread.root, replies: thread.replies.count, reply: { reply(thread.root) })
      .padding(.vertical, FeedLayout.rowPadding)
    ForEach(thread.replies) { post in
      Divider()
      FeedPostRow(
        post: post, answering: thread.answered(by: post, listedIn: thread.replies), reply: { reply(post) }
      )
      .padding(.vertical, FeedLayout.rowPadding)
    }
  }
}
