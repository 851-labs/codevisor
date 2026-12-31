import CodevisorCore
import CodevisorUI
import SwiftUI

struct HomeFeedButton: View {
  let open: () -> Void
  @Environment(AppEnvironment.self) private var environment

  var body: some View {
    Button("Feed", systemImage: FeedSymbol.name, action: open)
      .badge(environment.feed.hasUnread ? Text(verbatim: " ") : nil)
      .task { await environment.feed.activate() }
  }
}
