import Foundation

public struct AgentChatTabs: Sendable {
  public static let none = AgentChatTabs(sessions: [])

  private let sessionIds: Set<UUID>

  init(sessions: [ChatSession]) {
    sessionIds = Set(sessions.lazy.filter { $0.ownerAgent != nil }.map(\.id))
  }

  @MainActor
  public init(in workspace: Workspace, sessions: ProjectListModel) {
    let owned = workspace.chatSessionIds.filter {
      sessions.session($0, serverId: workspace.serverId)?.ownerAgent != nil
    }
    sessionIds = Set(owned)
  }

  public func listedTabIds(of workspace: Workspace) -> [UUID] {
    workspace.sideTabs.filter { isListed($0, openTabId: workspace.selectedCenterTabId) }.map(\.id)
  }

  public func listedTabs(of workspace: Workspace, openTabId: UUID?) -> [WorkspaceTab] {
    let mainId = workspace.mainTab.id
    return workspace.centerTabs.filter { $0.id == mainId || isListed($0, openTabId: openTabId) }
  }

  private func isListed(_ tab: WorkspaceTab, openTabId: UUID?) -> Bool {
    tab.id == openTabId || !holdsOnlyAgentChats(tab)
  }

  func replacementTabId(in previous: Workspace, surviving: Set<UUID>) -> UUID? {
    let order = [previous.mainTab.id] + listedTabIds(of: previous)
    return neighbor(of: previous.selectedCenterTabId, in: order, surviving: surviving)
  }

  func replacementPaneId(for id: UUID, in workspace: Workspace, surviving: Set<UUID>) -> UUID? {
    let listed = listedTabs(of: workspace, openTabId: workspace.selectedCenterTabId)
    let panes = listed.flatMap { $0.root.allGroups.flatMap(\.state.panes) }
    var order = panes.map(\.id)
    if let main = panes.firstIndex(where: workspace.isMainChatPane) {
      order.insert(order.remove(at: main), at: 0)
    }
    return neighbor(of: id, in: order, surviving: surviving)
  }

  private func neighbor(of id: UUID, in order: [UUID], surviving: Set<UUID>) -> UUID? {
    guard let index = order.firstIndex(of: id) else { return nil }

    return order[..<index].last(where: surviving.contains)
      ?? order[(index + 1)...].first(where: surviving.contains)
  }

  private func holdsOnlyAgentChats(_ tab: WorkspaceTab) -> Bool {
    let panes = tab.root.allGroups.flatMap(\.state.panes)
    guard !panes.isEmpty else { return false }
    return panes.allSatisfy { pane in
      guard pane.kind == .chat, let id = pane.chatSessionId else { return false }
      return sessionIds.contains(id)
    }
  }
}
