import Foundation

extension WorkspaceSyncModel {
  func closePaneLocally(
    id: UUID,
    workspaceId: UUID,
    repository: any WorkspaceRepository
  ) {
    guard let previous = repository.workspace(id: workspaceId) else { return }
    var workspace = previous
    guard workspace.closingPaneLocally(id: id) != nil else { return }
    workspace.restoreTabSelection(from: previous, agentChats: AgentChatTabs(in: previous, sessions: projectList))
    repository.save(workspace)
    deletePane(id: id, workspaceId: workspaceId)
  }
}

private struct LocalPaneCloseResult {
  var replacement: PaneDescriptorState?
}

extension Workspace {
  fileprivate mutating func closingPaneLocally(id: UUID) -> LocalPaneCloseResult? {
    let panes =
      centerTabs.flatMap { tab in
        tab.root.allGroups.flatMap(\.state.panes)
      }
    if panes.count == 1, panes[0].id == id {
      let replacement = PaneDescriptorState(
        id: id,
        kind: .newTab,
        name: "New tab",
        terminalKey: id.uuidString
      )
      guard replacePane(id: id, with: replacement) else { return nil }
      return LocalPaneCloseResult(replacement: replacement)
    }
    guard WorkspacePaneReconciler.removePane(id: id, from: &self) else { return nil }
    pruneOrphanedSubagentPanes()
    WorkspacePaneReconciler.pruneEmptyCenterTabs(in: &self)
    return LocalPaneCloseResult(replacement: nil)
  }

  private mutating func replacePane(id: UUID, with pane: PaneDescriptorState) -> Bool {
    for tabIndex in centerTabs.indices {
      for group in centerTabs[tabIndex].root.allGroups {
        guard group.state.panes.contains(where: { $0.id == id }) else { continue }
        centerTabs[tabIndex].root = centerTabs[tabIndex].root.updatingGroup(id: group.id) {
          state in
          var state = state
          guard let index = state.panes.firstIndex(where: { $0.id == id }) else {
            return state
          }
          state.panes[index] = pane
          if state.selectedPaneId == id { state.selectedPaneId = pane.id }
          return state
        }
        return true
      }
    }
    return false
  }
}
