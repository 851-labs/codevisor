import CodevisorCore
import CodevisorUI
import SwiftUI

extension HomeView {
  private var settingsPlacement: ToolbarItemPlacement {
    barsAreVertical ? .bottomBar : .topBarLeading
  }

  private var feedPlacement: ToolbarItemPlacement {
    layoutMode == .split || barsAreVertical ? .topBarLeading : .bottomBar
  }

  @ToolbarContentBuilder
  var homeSidebarToolbar: some ToolbarContent {
    ToolbarItem(placement: settingsPlacement) { settingsButton }
    if isFeedEnabled, hasRemoteMachines {
      ToolbarItem(placement: feedPlacement) { HomeFeedButton { openRoute(.feed) } }
    }
    VoiceCallTimerToolbarItem(besides: nil, placement: .topBarTrailing, onOpen: returnToVoiceCall)
    if hasRemoteMachines || showsSampleSidebar {
      ToolbarItem(placement: .topBarTrailing) {
        sidebarOptionsMenu
      }
    }
    if hasRemoteMachines {
      ToolbarItem(placement: .principal) {
        HomeSidebarModePicker(mode: $sidebarMode, position: sidebarPosition)
      }
      if let label = syncIndicator.label {
        ToolbarItem(placement: settingsPlacement) { syncStatusIcon(label: label) }
      }
    } else if let label = syncIndicator.label {
      ToolbarItem(placement: .principal) {
        HomeSyncIndicatorLabel(text: label, isOffline: syncIndicator.isOffline)
      }
    }
  }

  @ViewBuilder
  private var sidebarOptionsMenu: some View {
    if sidebarMode == .bots {
      HomeSidebarOptionsMenu(
        actions: sidebarActions.botSections, managesSections: !showsSampleSidebar, showsGrouping: false)
    } else {
      HomeSidebarOptionsMenu(actions: sidebarActions.workspaceSections, managesSections: !showsSampleSidebar)
    }
  }

  @ViewBuilder
  private func syncStatusIcon(label: String) -> some View {
    if syncIndicator.isOffline {
      Image(systemName: "wifi.slash")
        .foregroundStyle(.secondary)
        .accessibilityLabel(label)
    } else {
      ProgressView()
        .controlSize(.small)
        .accessibilityLabel(label)
    }
  }

  @ToolbarContentBuilder
  var newChatToolbarItems: some ToolbarContent {
    if showsNewChatToolbarButton {
      if barsAreVertical {
        newChatItem(placement: .topBarTrailing)
      } else {
        ToolbarSpacer(.flexible, placement: .bottomBar)
        newChatItem(placement: .bottomBar)
      }
    } else if showsNewBotToolbarButton {
      if barsAreVertical {
        ToolbarItem(placement: .topBarTrailing) { newBotButton }
      } else {
        ToolbarSpacer(.flexible, placement: .bottomBar)
        ToolbarItem(placement: .bottomBar) { newBotButton }
      }
    }
  }

  @ToolbarContentBuilder
  var sidebarNewChatToolbarItems: some ToolbarContent {
    if #available(iOS 27.0, *), showsNewChatToolbarButton {
      ToolbarSpacer(.flexible, placement: .bottomBar)
      ToolbarItem(placement: .bottomBar) { newChatButton }
    } else if #available(iOS 27.0, *), showsNewBotToolbarButton {
      ToolbarSpacer(.flexible, placement: .bottomBar)
      ToolbarItem(placement: .bottomBar) { newBotButton }
    }
  }

  @ViewBuilder
  var sidebarNewChatOverlay: some View {
    if #unavailable(iOS 27.0), showsNewChatToolbarButton {
      HomeComposeOverlayButton(image: Image(systemName: "square.and.pencil"), label: "New chat") { presentNewChat() }
    } else if #unavailable(iOS 27.0), showsNewBotToolbarButton {
      HomeComposeOverlayButton(image: CodevisorSymbol.mascotBadgePlus.image, label: "New Bot") { botEditor = .create }
    }
  }

  @ToolbarContentBuilder
  private func newChatItem(placement: ToolbarItemPlacement) -> some ToolbarContent {
    if #available(iOS 27.0, *) {
      ToolbarItem(placement: placement) { newChatButton }
        .visibilityPriority(.high)
        .matchedTransitionSource(id: Self.newChatTransitionID, in: newChatTransition)
    } else {
      ToolbarItem(placement: placement) { newChatButton }
        .matchedTransitionSource(id: Self.newChatTransitionID, in: newChatTransition)
    }
  }

  var newChatButton: some View {
    Button {
      presentNewChat()
    } label: {
      Label("New chat", systemImage: "square.and.pencil")
    }
    .buttonStyle(.glassProminent)
    .tint(.accentColor)
  }

  var newBotButton: some View {
    Button {
      botEditor = .create
    } label: {
      Label("New Bot", symbol: .mascotBadgePlus)
    }
    .buttonStyle(.glassProminent)
    .tint(.accentColor)
    .accessibilityIdentifier("sidebar.newBot")
  }
}
