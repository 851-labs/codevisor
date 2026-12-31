import CodevisorCore
import CodevisorUI
import SwiftUI

struct SidebarFeedRow: View {
  @SidebarSelectionRef var selection: SidebarSelection?
  let isHoverEnabled: Bool
  @Environment(AppEnvironment.self) private var environment
  @ClientPreference(FeatureFlag.feed.preferenceKey, default: false) private var isEnabled

  var body: some View {
    if isEnabled {
      SidebarActionRow(
        title: "Feed", systemImage: FeedSymbol.name, isSelected: selection == .feed, isHoverEnabled: isHoverEnabled,
        action: open
      )
      .overlay(alignment: .trailing) {
        if environment.feed.unreadCount > 0 {
          FeedUnreadBadge(count: environment.feed.unreadCount)
            .padding(.trailing, 8)
            .allowsHitTesting(false)
        }
      }
      .task { await environment.feed.activate() }
    }
  }

  private func open() {
    environment.feed.openThread = nil
    selection = .feed
  }
}
