import Foundation

public struct NavigationProjection: Sendable {
  public var projects: [Project] = []
  public var sessions: [ChatSession] = []
  public var workspaces: [Workspace] = []
  public var workspacesById: [UUID: Workspace] = [:]
  public var sessionIndex: [UUID: UUID] = [:]
  public var checkouts: [String: Checkout] = [:]

  public func handle(for session: ChatSession) -> String? {
    sessionIndex[session.id].flatMap { workspacesById[$0]?.handle }
  }

  public func checkout(for session: ChatSession) -> Checkout? {
    session.checkoutId.flatMap { checkouts[$0.lowercased()] }
  }

  public static let empty = NavigationProjection()
}

enum NavigationProjectionBuilder {
  static func workspace(
    from record: ServerWorkspace, machineId: String, worktreeName: String?
  ) -> Workspace? {
    guard let id = UUID(uuidString: record.id), let projectId = UUID(uuidString: record.projectId),
      let createdAt = try? ServerDateCoding.date(from: record.createdAt)
    else {
      Log.sync.error("Dropping unmappable server workspace \(record.id, privacy: .public)")
      return nil
    }
    let placeholder = WorkspaceTab.placeholder()
    var workspace = Workspace(
      id: id, name: record.name, handle: record.handle, hasCustomName: record.hasCustomName,
      rootDirectory: record.rootDirectory,
      worktreeName: worktreeName, serverId: machineId, projectId: projectId, centerTabs: [placeholder],
      createdAt: createdAt, isArchived: record.isArchived, isServerSynced: true)
    workspace.sidebarPosition = record.sidebarPosition
    workspace.archivedAt = record.archivedAt.flatMap { try? ServerDateCoding.date(from: $0) }
    workspace.sidebarOrderRevision = record.sidebarOrderRevision ?? 0
    workspace.git = record.git
    workspace.hostServerId = record.serverId
    workspace.mainSessionId = record.mainSessionId.flatMap(UUID.init(uuidString:))
    return workspace
  }

  static func workspace(from draft: WorkspaceDraft, layout: DeviceLayout) -> Workspace {
    var workspace = Workspace(
      id: draft.id, name: draft.name, handle: draft.handle, rootDirectory: draft.rootDirectory,
      worktreeName: draft.worktreeName,
      serverId: draft.serverId, projectId: draft.projectId, centerTabs: layout.tabs,
      selectedCenterTabId: layout.selectedTabId, createdAt: draft.createdAt, isServerSynced: false,
      sidebarOrderHead: nil)
    workspace.sidebarPosition = draft.sidebarPosition ?? workspace.sidebarPosition
    return workspace
  }
}
