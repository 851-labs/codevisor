import CodevisorCore
import SwiftUI

struct FeedTimelineFooter: View {
  let isEmpty: Bool
  @Environment(AppEnvironment.self) private var environment

  private var feed: FeedModel { environment.feed }

  var body: some View {
    if feed.hasMore {
      progress
        .task(id: feed.threads.count) { await feed.loadMore() }
    } else if isEmpty {
      if feed.isLoading { progress } else { empty }
    }
  }

  private var empty: some View {
    ContentUnavailableView(
      "No Posts Yet", systemImage: FeedSymbol.name,
      description: Text("Your agents and bots post short updates here as they work.")
    )
    .padding(.top, 60)
  }

  private var progress: some View {
    ProgressView()
      .controlSize(.small)
      .frame(maxWidth: .infinity)
      .padding(24)
  }
}
