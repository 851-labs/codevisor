import CodevisorClient
import Foundation

@testable import CodevisorCore

@MainActor
final class NavigationFixture {
  let persistence: InMemoryStore
  let store: NavigationStore
  let projectList: ProjectListModel
  let workspaces: ProjectedWorkspaceRepository
  let workspaceSync: WorkspaceSyncModel

  init(
    persistence: InMemoryStore = InMemoryStore(),
    launchSnapshot: ClientLaunchSnapshot? = nil,
    clientCache: ClientCache? = nil,
    clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping () -> Date = Date.init
  ) {
    self.persistence = persistence
    store = NavigationStore(
      store: persistence, launchSnapshot: launchSnapshot, clientCache: clientCache, clock: clock, now: now)
    projectList = ProjectListModel()
    projectList.navigationStore = store
    workspaces = ProjectedWorkspaceRepository(store: store)
    workspaceSync = WorkspaceSyncModel(repository: workspaces, projectList: projectList)
    workspaceSync.navigationStore = store
    store.attach(projectList: projectList, repository: workspaces)
  }

  func install(
    machineId: String = "local",
    projects: [Project] = [],
    sessions: [ChatSession] = [],
    workspaces: [Workspace] = [],
    cursor: Int = 1
  ) async {
    for workspace in workspaces {
      store.layouts.setLayout(DeviceLayout(workspace), for: workspace.id)
    }
    await store.replace(
      .fixture(projects: projects, sessions: sessions, workspaces: workspaces, cursor: cursor),
      machineId: machineId, requestedAt: Date())
  }
}

extension ServerNavigationSnapshot {
  static func fixture(
    projects: [Project] = [],
    sessions: [ChatSession] = [],
    workspaces: [Workspace] = [],
    cursor: Int = 1
  ) -> ServerNavigationSnapshot {
    var assignments: [UUID: UUID] = [:]
    for workspace in workspaces {
      for sessionId in workspace.chatSessionIds { assignments[sessionId] = workspace.id }
    }
    return ServerNavigationSnapshot(
      eventCursor: cursor,
      projects: projects.map(serverProject(from:)),
      sessions: sessions.map { session in
        var record = serverSession(from: session)
        record.workspaceId = assignments[session.id]?.uuidString
        return record
      },
      workspaces: workspaces.map(WorkspaceSyncModel.serverWorkspace(from:)),
      panes: workspaces.flatMap { workspace in
        workspace.allPanes.compactMap { pane in
          pane.kind.isDeviceLocal
            ? nil : ServerPaneMapping.record(from: pane, workspaceId: workspace.id, createdAt: workspace.createdAt)
        }
      })
  }
}

extension ProjectListModel {
  @MainActor
  static func fixture() -> ProjectListModel { NavigationFixture().projectList }
}
