import Foundation

extension AppEnvironment {
  public nonisolated static let pinnedWorkspacesKey = "sidebar.pinnedWorkspaces"

  public func moveWorkspace(_ id: UUID, to destination: SidebarPlacement.Destination) {
    switch destination {
    case .pinned:
      setWorkspacePinned(id, true)
    case let .section(section):
      workspaceSections.move(id, to: section)
      setWorkspacePinned(id, false)
    }
  }

  public func placeWorkspace(_ id: UUID, at placement: SidebarPlacement, among siblings: [UUID], movingSection: Bool) {
    if movingSection { moveWorkspace(id, to: placement.destination) }
    guard siblings.count > 1, let workspace = workspaces.workspace(id: id) else { return }

    workspaceSync.reorderWorkspace(id: id, visibleIDs: siblings, client: machines.client(for: workspace.serverId))
  }

  private func setWorkspacePinned(_ id: UUID, _ pinned: Bool) {
    var pins = preferences.value(forKey: Self.pinnedWorkspacesKey, default: [String]())
    guard pins.contains(id.uuidString) != pinned else { return }

    if pinned {
      pins.append(id.uuidString)
    } else {
      pins.removeAll { $0 == id.uuidString }
    }
    preferences.set(pins, forKey: Self.pinnedWorkspacesKey)
  }
}
