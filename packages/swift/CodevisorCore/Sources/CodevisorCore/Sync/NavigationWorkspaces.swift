import Foundation
import Observation

@MainActor
@Observable
public final class WorkspaceEntry: Identifiable {
  public let id: UUID
  public private(set) var workspace: Workspace?
  public private(set) var generation: UInt64 = 0

  init(id: UUID, workspace: Workspace?) {
    self.id = id
    self.workspace = workspace
  }

  func update(_ workspace: Workspace?) {
    guard workspace != self.workspace else { return }
    self.workspace = workspace
    generation &+= 1
  }
}

public struct WorkspaceSidebarItem: Equatable, Identifiable, Sendable {
  public let id: UUID
  public let serverId: String
  public let projectId: UUID
  public let routingChatIds: [UUID]
  public let parent: WorkspaceParentLink?
  public let isBotHome: Bool
  public let isRestoring: Bool
  public let hasNoProject: Bool

  public init(
    id: UUID, serverId: String, projectId: UUID, routingChatIds: [UUID], parent: WorkspaceParentLink? = nil,
    isBotHome: Bool = false, isRestoring: Bool = false, hasNoProject: Bool = false
  ) {
    self.id = id
    self.serverId = serverId
    self.projectId = projectId
    self.routingChatIds = routingChatIds
    self.parent = parent
    self.isBotHome = isBotHome
    self.isRestoring = isRestoring
    self.hasNoProject = hasNoProject
  }

  public var parentWorkspaceId: UUID? { parent?.workspaceId }
}

extension NavigationWorkspaces {
  public var botHomeIds: Set<UUID> {
    Set((sidebar + archived).filter(\.isBotHome).map(\.id))
  }
}

@MainActor
@Observable
public final class NavigationWorkspaces {
  @ObservationIgnored private var entries: [UUID: WorkspaceEntry] = [:]
  public private(set) var sidebar: [WorkspaceSidebarItem] = []
  public private(set) var archived: [WorkspaceSidebarItem] = []
  @ObservationIgnored private var sidebarIndex: [UUID: UUID] = [:]
  @ObservationIgnored private var parentIndex: [UUID: WorkspaceParentLink] = [:]
  @ObservationIgnored private var projectKinds = SidebarProjectKinds()
  @ObservationIgnored private var closedChatIndex: [UUID: UUID] = [:]
  @ObservationIgnored private var placements: [UUID: WorkspaceSidebarPlacement] = [:]
  @ObservationIgnored private var projectedArchived: [Workspace] = []
  @ObservationIgnored private var kept: [UUID: Workspace] = [:]
  @ObservationIgnored var lookup: (UUID) -> Workspace? = { _ in nil }

  init() {}

  public func entry(_ id: UUID) -> WorkspaceEntry {
    if let existing = entries[id] { return existing }
    let created = WorkspaceEntry(id: id, workspace: lookup(id) ?? kept[id])
    entries[id] = created
    return created
  }

  func apply(_ projection: NavigationProjection, changed: Set<UUID>, removed: Set<UUID>) {
    for id in changed { entries[id]?.update(projection.workspacesById[id] ?? kept[id]) }
    for id in removed { entries[id]?.update(kept[id]) }
    let moved = updatePlacements(projection, changed: changed, removed: removed)
    let parents = Self.parentLinks(in: projection)
    let kinds = SidebarProjectKinds(projection.projects)
    let closedChats = Self.closedChats(in: projection)
    guard
      moved || projection.sessionIndex != sidebarIndex || parents != parentIndex || kinds != projectKinds
        || closedChats != closedChatIndex
    else { return }
    sidebarIndex = projection.sessionIndex
    parentIndex = parents
    projectKinds = kinds
    closedChatIndex = closedChats
    let live = Self.live(from: projection, parents: parents, closedChats: closedChats, placements: placements)
    if live != sidebar { sidebar = live }
    projectedArchived = projection.workspaces.filter(\.isArchived)
    let nextArchived = Self.archived(projectedArchived + keptOnly, kinds: kinds)
    if nextArchived != archived { archived = nextArchived }
  }

  func setKept(_ workspaces: [Workspace]) {
    let next = Dictionary(workspaces.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    guard next != kept else { return }
    let touched = Set(kept.keys).union(next.keys)
    kept = next
    for id in touched { entries[id]?.update(lookup(id) ?? kept[id]) }
    let nextArchived = Self.archived(projectedArchived + keptOnly, kinds: projectKinds)
    if nextArchived != archived { archived = nextArchived }
  }

  public func holds(_ id: UUID) -> Bool {
    lookup(id) != nil
  }

  private var keptOnly: [Workspace] {
    let projected = Set(projectedArchived.map(\.id))
    return kept.values.filter { !projected.contains($0.id) && lookup($0.id) == nil }
  }

  private func updatePlacements(_ projection: NavigationProjection, changed: Set<UUID>, removed: Set<UUID>) -> Bool {
    var moved = false
    for id in changed.union(removed) {
      let placement = projection.workspacesById[id].map(WorkspaceSidebarPlacement.init)
      guard placement != placements[id] else { continue }
      placements[id] = placement
      moved = true
    }
    return moved
  }

  static func archived(_ workspaces: [Workspace], kinds: SidebarProjectKinds) -> [WorkspaceSidebarItem] {
    workspaces
      .sorted { lhs, rhs in
        let lhsArchivedAt = lhs.archivedAt ?? lhs.createdAt
        let rhsArchivedAt = rhs.archivedAt ?? rhs.createdAt
        if lhsArchivedAt != rhsArchivedAt { return lhsArchivedAt > rhsArchivedAt }
        return lhs.id.uuidString < rhs.id.uuidString
      }
      .map { workspace in
        WorkspaceSidebarItem(
          id: workspace.id, serverId: workspace.serverId, projectId: workspace.projectId,
          routingChatIds: workspace.mainFirstChatSessionIds,
          isBotHome: kinds.bots.contains(workspace.projectId), isRestoring: workspace.isRestoring,
          hasNoProject: kinds.scratch.contains(workspace.projectId))
      }
  }

  func update(_ workspace: Workspace, sessionWorkspace: (UUID) -> UUID?) {
    entries[workspace.id]?.update(workspace)
    let routed = workspace.mainFirstChatSessionIds.filter { sessionWorkspace($0) == workspace.id }
    func refreshed(_ current: WorkspaceSidebarItem) -> WorkspaceSidebarItem {
      WorkspaceSidebarItem(
        id: workspace.id, serverId: workspace.serverId, projectId: workspace.projectId,
        routingChatIds: routed.isEmpty ? current.routingChatIds : routed, parent: current.parent,
        isBotHome: current.isBotHome, isRestoring: workspace.isRestoring,
        hasNoProject: projectKinds.scratch.contains(workspace.projectId))
    }
    if let index = sidebar.firstIndex(where: { $0.id == workspace.id }) {
      let item = refreshed(sidebar[index])
      if sidebar[index] != item { sidebar[index] = item }
    }
  }

  static func closedChats(in projection: NavigationProjection) -> [UUID: UUID] {
    var indexedChats: [UUID: UUID] = [:]
    for session in projection.sessions {
      guard let workspaceId = projection.sessionIndex[session.id], indexedChats[workspaceId] == nil else { continue }
      indexedChats[workspaceId] = session.id
    }
    return indexedChats
  }

  static func live(
    from projection: NavigationProjection, parents: [UUID: WorkspaceParentLink], closedChats indexedChats: [UUID: UUID],
    placements: [UUID: WorkspaceSidebarPlacement]
  ) -> [WorkspaceSidebarItem] {
    let live = projection.workspaces.filter { !$0.isArchived }
      .map { (workspace: $0, position: placements[$0.id]?.position ?? $0.effectiveSidebarPosition) }
      .sorted { lhs, rhs in
        if lhs.position != rhs.position { return lhs.position < rhs.position }
        if lhs.workspace.serverId != rhs.workspace.serverId { return lhs.workspace.serverId < rhs.workspace.serverId }
        return lhs.workspace.id.uuidString < rhs.workspace.id.uuidString
      }
    let kinds = SidebarProjectKinds(projection.projects)
    return live.compactMap { entry in
      let workspace = entry.workspace
      let routed = workspace.mainFirstChatSessionIds.filter { projection.sessionIndex[$0] == workspace.id }
      guard workspace.chatSessionIds.isEmpty || !routed.isEmpty else { return nil }
      let fallback = indexedChats[workspace.id].map { [$0] } ?? []
      return WorkspaceSidebarItem(
        id: workspace.id, serverId: workspace.serverId, projectId: workspace.projectId,
        routingChatIds: routed.isEmpty ? fallback : routed, parent: parents[workspace.id],
        isBotHome: kinds.bots.contains(workspace.projectId), isRestoring: workspace.isRestoring,
        hasNoProject: kinds.scratch.contains(workspace.projectId))
    }
  }

  static func parentLinks(in projection: NavigationProjection) -> [UUID: WorkspaceParentLink] {
    var parents: [UUID: WorkspaceParentLink] = [:]
    for session in projection.sessions {
      guard let source = session.parentAgent,
        let workspaceId = projection.sessionIndex[session.id],
        let parentId = projection.sessionIndex[source.agentId], parentId != workspaceId,
        projection.workspacesById[workspaceId] != nil,
        projection.workspacesById[parentId]?.hostServerId == source.machineId,
        parents[workspaceId].map({ session.createdAt < $0.linkedAt }) ?? true
      else { continue }
      parents[workspaceId] = WorkspaceParentLink(
        workspaceId: parentId, linkedAt: session.createdAt,
        isQuiet: session.createdByAgent != nil)
    }
    return parents
  }

  func remove(_ id: UUID) {
    entries[id]?.update(nil)
  }
}
