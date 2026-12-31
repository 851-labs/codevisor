import CodevisorCore
import CodevisorUI
import SwiftUI

struct FeedDetail: View {
  @Environment(AppEnvironment.self) private var environment

  var body: some View {
    let feed = environment.feed
    ZStack {
      FeedTimelineView { feed.openThread = $0 }
        .feedLayer(isShown: feed.openThread == nil)
      if let target = feed.openThread {
        FeedThreadView(target: target) { feed.openThread = nil }
      }
    }
  }
}

extension View {
  func feedLayer(isShown: Bool) -> some View {
    opacity(isShown ? 1 : 0)
      .disabled(!isShown)
      .allowsHitTesting(isShown)
      .accessibilityHidden(!isShown)
  }
}
