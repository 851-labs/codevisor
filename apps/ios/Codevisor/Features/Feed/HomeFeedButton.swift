import CodevisorCore
import CodevisorUI
import SwiftUI

struct HomeFeedButton: View {
  let open: () -> Void
  @Environment(AppEnvironment.self) private var environment

  var body: some View {
    Button("Feed", systemImage: FeedSymbol.name) {
      environment.feed.leave()
      open()
    }
    .badge(environment.feed.unreadCount)
    .task { await environment.feed.activate() }
  }
}
