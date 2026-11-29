import Foundation
import Observation

@MainActor
@Observable
final class SidebarNestedTabIndex {
  private var version = 0
  @ObservationIgnored private var tabs: [UUID: [UUID]] = [:]
  @ObservationIgnored private var tracked: Set<UUID> = []
  @ObservationIgnored private var source: SidebarNestedTabs?

  func tabs(of workspaceIDs: [UUID], source: SidebarNestedTabs) -> [UUID: [UUID]] {
    _ = version
    self.source = source
    var shown: [UUID: [UUID]] = [:]
    for id in workspaceIDs {
      if !tracked.contains(id) { track(id) }
      if let listed = tabs[id] { shown[id] = listed }
    }
    return shown
  }

  private func track(_ id: UUID) {
    tracked.insert(id)
    tabs[id] = withObservationTracking {
      source?.tabs(of: id)
    } onChange: { [weak self] in
      Task { @MainActor in self?.refresh(id) }
    }
  }

  private func refresh(_ id: UUID) {
    let previous = tabs[id]
    track(id)
    if tabs[id] != previous { version += 1 }
  }
}
