import CodevisorCore
import CodevisorUI
import SwiftUI

extension HomeView {
  var refreshableNavigationContent: some View {
    sidebarActionHandler.actions = sidebarActions
    return HomeSidebarLiveList(
      actions: sidebarActionHandler,
      splitNavigation: layoutMode == .split ? navigation : nil,
      gitLookups: sidebarGitLookups,
      launch: launch,
      mode: $sidebarMode
    )
    .environment(sidebarPosition)
    .toolbarBackground(.hidden, for: .navigationBar)
  }

  #if DEBUG
    var sampleSidebar: some View {
      HomeSidebarSampleData.Sidebar(isSelectable: layoutMode == .split)
    }
  #endif
}
