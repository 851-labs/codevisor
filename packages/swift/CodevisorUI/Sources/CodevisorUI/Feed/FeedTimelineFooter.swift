import CodevisorCore
import SwiftUI

struct FeedTimelineFooter: View {
  let isEmpty: Bool
  let compose: () -> Void
  @Environment(AppEnvironment.self) private var environment

  private var feed: FeedModel { environment.feed }

  var body: some View {
    if feed.hasMore {
      progress
        .task(id: feed.threads.count) { await feed.loadMore() }
    } else if isEmpty {
      if feed.isLoading { progress } else { FeedEmptyState(compose: compose) }
    }
  }

  private var progress: some View {
    ProgressView()
      .controlSize(.small)
      .frame(maxWidth: .infinity)
      .padding(24)
  }
}
