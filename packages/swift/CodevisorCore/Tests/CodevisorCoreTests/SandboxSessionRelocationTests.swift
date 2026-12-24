import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Moving a first-send chat onto its sandbox")
struct SandboxSessionRelocationTests {
  private let navigation = NavigationFixture()
  private let owner = Project(
    id: UUID(), serverId: "local", name: "hello-world", repoUrl: "https://github.com/acme/hello-world",
    repoKey: "github.com/acme/hello-world")
  private let remote = Project(
    id: UUID(), serverId: "cloud:vm", name: "hello-world", repoUrl: "https://github.com/acme/hello-world")

  @Test("A lost sandbox waits for its workspace and follows only its replacement")
  func replacementRoute() {
    let id = UUID()
    var box = ServerSandbox(
      id: "box", vendor: "daytona", name: "Sandbox", state: "creating", workspaceId: id.uuidString.lowercased())
    box.createdOn = "codevisor-cloud"
    func route(_ workspaceId: UUID) -> SandboxSessionRelocation.Replacement {
      SandboxSessionRelocation.replacement(for: workspaceId, from: remote.serverId, in: [box])
    }
    #expect(route(id) == .waiting)
    #expect(route(UUID()) == .removed)
    box.state = "ready"
    box.deviceId = "vm"
    #expect(route(id) == .removed)
    box.deviceId = "new"
    #expect(route(id) == .moved("cloud:new"))
    box.state = "archived"
    #expect(route(id) == .removed)
  }

  @Test("A sandbox draft uses the server's first choice of handle before it connects")
  func provisionalHandle() throws {
    let id = try #require(UUID(uuidString: "00000000-0000-4000-8000-000012345678"))
    let workspace = Workspace(
      id: id, name: "Fix sidebar", rootDirectory: nil, serverId: owner.serverId, projectId: owner.id,
      centerTabs: [.placeholder()])
    #expect(SandboxSessionRelocation.relocatedWorkspace(workspace, to: remote).handle == "havarti")
  }

  @Test("The chat's workspace moves to the new machine and stays routed once that machine lists it")
  func workspaceFollowsTheChat() async {
    await navigation.install(projects: [owner])
    let previous = navigation.projectList.newSession(in: owner, title: "Hi", syncToServer: false)
    let draft = draftWorkspace(for: previous)
    let relocated = moved(previous)

    SandboxSessionRelocation.relocate(
      previous, to: relocated, project: remote,
      projectList: navigation.projectList, workspaces: navigation.workspaces)
    await listOnRemote(relocated, workspace: SandboxSessionRelocation.relocatedWorkspace(draft, to: remote))

    #expect(navigation.workspaces.workspace(id: draft.id)?.serverId == remote.serverId)
    #expect(navigation.workspaces.workspace(id: draft.id)?.handle == draft.handle)
    #expect(navigation.store.layouts.draft(id: draft.id) == nil)
    #expect(
      navigation.workspaceSync.routeDisposition(
        sessionId: relocated.id, serverId: remote.serverId, preservingSelectedPane: true) == .keep)
  }

  @Test("The first send stays in its repository with the resolved agent and title before any navigation snapshot")
  func routeFollowsTheMovedWorkspace() async throws {
    await navigation.install(projects: [owner])
    let previous = navigation.projectList.newSession(in: owner, title: "Hi", syncToServer: false)
    let draft = draftWorkspace(for: previous)

    let controller = SessionController(
      project: owner, configCache: ConfigOptionCache(store: InMemoryStore()), serverClient: nil)
    controller.serverSession = previous
    controller.onSandboxReady = { previous, relocated, project in
      SandboxSessionRelocation.relocate(
        previous, to: relocated, project: project, projectList: navigation.projectList,
        workspaces: navigation.workspaces)
    }
    controller.relocateSession(to: remote, harnessId: "codex")
    navigation.projectList.setAgentSessionId("thread", for: previous.id, serverId: remote.serverId)

    let item = try #require(navigation.store.workspaceEntries.sidebar.first { $0.id == draft.id })
    #expect(navigation.projectList.fleetActiveProjectGroups.count == 1)
    #expect(navigation.workspaces.workspace(id: draft.id)?.name == previous.title)
    #expect(navigation.projectList.mainChat(of: item)?.id == previous.id)
    #expect(navigation.projectList.mainChat(of: item)?.harnessId == "codex")
    #expect(navigation.projectList.mainChat(of: item)?.agentSessionId == "thread")
    #expect(
      navigation.store.pendingIntents.filter { $0.machineId == remote.serverId }.allSatisfy {
        $0.intent.isSentElsewhere
      })
    #expect(navigation.workspaceSync.routeDisposition(workspaceId: draft.id, anchorSessionId: previous.id) == .keep)
  }

  @Test("An older sandbox draft recovers only from its own machine and keeps the original chat")
  func recoverExistingDraft() async throws {
    await navigation.install(projects: [owner])
    let previous = navigation.projectList.newSession(in: owner, title: "Hi", syncToServer: false)
    let draft = draftWorkspace(for: previous)
    let chat = moved(previous)
    navigation.projectList.registerServerProject(remote)
    navigation.projectList.withdrawExpectedSession(previous)
    navigation.projectList.enqueue(.upsertSession(chat, workspaceId: nil), serverId: remote.serverId)
    navigation.workspaces.delete(id: draft.id)
    navigation.workspaces.save(SandboxSessionRelocation.relocatedWorkspace(draft, to: remote))
    var sandbox = ServerSandbox(
      id: "box", vendor: "daytona", name: "Sandbox", state: "ready", deviceId: "other",
      remoteProjectId: remote.id.uuidString, workspaceId: draft.id.uuidString, projectId: owner.id.uuidString)
    sandbox.harnessId = "codex"
    SandboxSessionRelocation.reconcileDrafts(for: [sandbox], projectList: navigation.projectList)
    #expect(navigation.projectList.session(chat.id, serverId: chat.serverId)?.harnessId == "")
    sandbox.deviceId = "vm"
    SandboxSessionRelocation.reconcileDrafts(for: [sandbox], projectList: navigation.projectList)
    #expect(navigation.projectList.session(chat.id, serverId: chat.serverId)?.harnessId == "codex")
    #expect(navigation.projectList.fleetActiveProjectGroups.count == 1)
    #expect(navigation.workspaces.workspace(id: draft.id)?.name == chat.title)
    #expect(navigation.workspaces.workspace(id: draft.id)?.handle == draft.handle)
  }

  private func draftWorkspace(for session: ChatSession) -> Workspace {
    navigation.workspaces.ensureWorkspace(
      for: WorkspaceSessionSeed(
        sessionId: session.id, initialName: owner.name, serverId: owner.serverId, projectId: owner.id,
        rootDirectory: "/owner/hello-world", worktreeName: nil, assignedWorkspaceId: nil),
      legacyGroups: nil)
  }

  private func moved(_ session: ChatSession) -> ChatSession {
    var relocated = session
    relocated.serverId = remote.serverId
    relocated.projectId = remote.id
    return relocated
  }

  private func listOnRemote(_ session: ChatSession, workspace: Workspace) async {
    var listed = workspace
    listed.isServerSynced = true
    await navigation.install(
      machineId: remote.serverId, projects: [remote], sessions: [session], workspaces: [listed])
  }
}
