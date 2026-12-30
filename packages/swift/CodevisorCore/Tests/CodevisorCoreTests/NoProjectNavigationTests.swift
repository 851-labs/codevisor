import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("No-project navigation")
struct NoProjectNavigationTests {
  @Test("Only workspaces in a scratch project are listed as having no project")
  func scratchWorkspacesHaveNoProject() async {
    let fixture = NavigationFixture()
    let regular = Project.fromFolder(URL(fileURLWithPath: "/tmp/regular"))
    let scratch = Project.fromFolder(URL(fileURLWithPath: "/tmp/provolone"))
    let chats = [regular, scratch].map { ChatSession(projectId: $0.id, harnessId: "codex", title: $0.name) }
    let workspaces = zip([regular, scratch], chats).map { project, chat in
      Workspace(
        name: project.name, rootDirectory: project.folderURL.path, serverId: "local", projectId: project.id,
        centerTabs: [WorkspaceTab(root: .leaf(.centerInitial(sessionId: chat.id)))],
        createdAt: Date(timeIntervalSince1970: 0), isServerSynced: true)
    }
    for workspace in workspaces {
      fixture.store.layouts.setLayout(DeviceLayout(workspace), for: workspace.id)
    }
    var snapshot = ServerNavigationSnapshot.fixture(
      projects: [regular, scratch], sessions: chats, workspaces: workspaces)
    snapshot.projects = snapshot.projects.map { project in
      var project = project
      project.isScratch = project.id == scratch.id.uuidString
      return project
    }

    await fixture.store.replace(snapshot, machineId: "local", requestedAt: Date())

    let listed = fixture.store.workspaceEntries.sidebar
    #expect(listed.count == 2)
    #expect(listed.filter(\.hasNoProject).map(\.id) == [workspaces[1].id])
  }
}
