import Foundation

@MainActor
public enum SandboxSessionRelocation {
  public enum Replacement: Equatable, Sendable {
    case waiting
    case moved(String)
    case removed
  }

  public static func replacement(
    for workspaceId: UUID, from serverId: String, in sandboxes: [ServerSandbox]
  ) -> Replacement {
    for sandbox in sandboxes
    where sandbox.createdOn == CloudSandboxClient.ownerDeviceId
      && sandbox.workspaceId.flatMap(UUID.init(uuidString:)) == workspaceId
    {
      switch sandbox.resolvedState {
      case .creating, .bootstrapping, .syncing, .cloning:
        return .waiting
      case .ready:
        guard let deviceId = sandbox.deviceId else { return .waiting }
        let destination = CodevisorMachine.cloudIdPrefix + deviceId
        if destination != serverId { return .moved(destination) }
      default:
        continue
      }
    }
    return .removed
  }

  public static func relocate(
    _ previous: ChatSession,
    to relocated: ChatSession,
    project: Project,
    projectList: ProjectListModel,
    workspaces: any WorkspaceRepository
  ) {
    let source = projectList.projects.first { $0.id == previous.projectId && $0.serverId == previous.serverId }
    let remote = identified(project, from: source)
    projectList.enqueue(.expectProject(remote), serverId: remote.serverId)
    projectList.navigationStore?.withdrawExpectedSession(previous.id, machineId: previous.serverId)
    projectList.enqueue(.expectSession(relocated), serverId: relocated.serverId)
    relocateWorkspace(of: relocated, to: remote, in: workspaces)
  }

  private static func identified(_ project: Project, from source: Project?) -> Project {
    guard project.repoKey == nil, !project.isScratch, let url = project.repoUrl, !url.isEmpty,
      let source, !source.isScratch, source.repoUrl == url
    else { return project }
    var copy = project
    copy.repoKey = source.repoKey
    return copy
  }

  static func reconcileDrafts(for sandboxes: [ServerSandbox], projectList: ProjectListModel) {
    guard let store = projectList.navigationStore else { return }
    for sandbox in sandboxes where sandbox.resolvedState == .ready {
      guard let deviceId = sandbox.deviceId, let id = sandbox.workspaceId.flatMap(UUID.init(uuidString:)),
        let workspace = store.projection.workspacesById[id], workspace.isDraft,
        workspace.serverId == CodevisorMachine.cloudIdPrefix + deviceId,
        workspace.projectId == sandbox.remoteProjectId.flatMap(UUID.init(uuidString:)),
        workspace.chatSessionIds.count == 1, let chatId = workspace.chatSessionIds.first,
        var chat = projectList.session(chatId, serverId: workspace.serverId), chat.projectId == workspace.projectId,
        let project = projectList.projects.first(where: { $0.id == chat.projectId && $0.serverId == chat.serverId })
      else { continue }

      if project.repoKey == nil {
        let sourceId = sandbox.projectId.flatMap(UUID.init(uuidString:))
        let source = projectList.projects.first { $0.id == sourceId }
        let remote = identified(project, from: source)
        if remote.repoKey != nil { projectList.enqueue(.expectProject(remote), serverId: chat.serverId) }
      }
      guard chat.harnessId.isEmpty, let harnessId = sandbox.harnessId, !harnessId.isEmpty else { continue }
      chat.harnessId = harnessId
      projectList.enqueue(.expectSession(chat), serverId: chat.serverId)
      if workspace.name == project.name, !chat.title.isEmpty, var draft = store.layouts.draft(id: id),
        let layout = store.layouts.layout(for: id)
      {
        draft.name = chat.title
        store.addDraft(draft, layout: layout)
      }
    }
  }

  public static func relocatedWorkspace(_ workspace: Workspace, to project: Project) -> Workspace {
    var moved = Workspace(
      id: workspace.id,
      name: workspace.name,
      handle: workspace.handle,
      hasCustomName: workspace.hasCustomName,
      rootDirectory: nil,
      serverId: project.serverId,
      projectId: project.id,
      centerTabs: workspace.centerTabs,
      selectedCenterTabId: workspace.selectedCenterTabId,
      createdAt: workspace.createdAt,
      isArchived: workspace.isArchived
    )
    moved.sidebarPosition = workspace.sidebarPosition
    return moved
  }

  private static func relocateWorkspace(
    of session: ChatSession,
    to project: Project,
    in workspaces: any WorkspaceRepository
  ) {
    guard let workspaceId = workspaces.workspaceId(forSession: session.id),
      let workspace = workspaces.workspace(id: workspaceId)
    else { return }
    var moved = relocatedWorkspace(workspace, to: project)
    if !workspace.hasCustomName, workspace.chatSessionIds == [session.id], !session.title.isEmpty {
      moved.name = session.title
    }
    workspaces.delete(id: workspaceId)
    workspaces.save(moved)
  }
}

extension SessionController {
  func relocateSession(to remote: Project, harnessId: String) {
    guard let previous = serverSession else { return }
    var relocated = previous
    relocated.serverId = remote.serverId
    relocated.projectId = remote.id
    relocated.harnessId = harnessId
    if let chatDrafts, let draft = chatDrafts[previous] {
      chatDrafts[relocated] = draft
      chatDrafts[previous] = nil
    }
    serverSession = relocated
    onSandboxReady?(previous, relocated, remote)
  }
}
