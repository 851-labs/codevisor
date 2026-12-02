import Foundation
import Testing
import ACPKit
import CodevisorTestSupport
@testable import CodevisorCore

@MainActor
@Suite("AppEnvironment and harness services")
struct AppEnvironmentTests {
  @Test("Debug builds use isolated development defaults")
  func debugVariantDefaults() {
    #if DEBUG
      #expect(CodevisorAppVariant.isDevelopment)
      #expect(CodevisorAppVariant.localServerPort == CodevisorAppVariant.developmentPort)
      #expect(CodevisorAppVariant.applicationSupportDirectoryName == "Codevisor Development")
    #else
      #expect(!CodevisorAppVariant.isDevelopment)
      #expect(CodevisorAppVariant.localServerPort == CodevisorAppVariant.productionPort)
      #expect(CodevisorAppVariant.applicationSupportDirectoryName == "Codevisor")
    #endif
  }

  @Test("Preview model selection survives a capabilities refresh")
  func previewCapabilitiesRefresh() async {
    let capability = ServerHarnessCapability(
      harness: SessionController.previewHarnesses[0], modes: nil,
      configOptions: [
        SessionConfigOption(
          id: "model", name: "Model", category: "model", currentValue: "demo",
          options: [SessionConfigSelectOption(value: "demo", name: "Demo model")])
      ])
    let environment = AppEnvironment.preview(seedCapabilities: [capability])
    let serverId = environment.defaultComposerServerId
    let controller = SessionController(
      project: .runTargetPlaceholder(serverId: serverId), configCache: environment.configCache,
      serverClient: environment.machines.client(for: serverId))
    await controller.prepare()
    await controller.setConfigOption("model", "demo")
    #expect(controller.modelOption?.currentName == "Demo model")
    controller.invalidateHarnessCapabilities()
    await controller.prepare()
    #expect(controller.modelOption?.currentName == "Demo model")
  }

  @Test("Harness catalog invalidation is isolated per machine")
  func harnessCatalogInvalidation() {
    let environment = AppEnvironment.preview()

    #expect(environment.harnessCatalogRevision(for: "local") == 0)
    #expect(environment.harnessCatalogRevision(for: "remote") == 0)

    environment.harnessCatalogDidChange(onServer: "local")
    environment.harnessCatalogDidChange(onServer: "local")

    #expect(environment.harnessCatalogRevision(for: "local") == 2)
    #expect(environment.harnessCatalogRevision(for: "remote") == 0)
  }

  @Test("A settled sign-in probe on a machine invalidates only that machine's catalog")
  func harnessAuthEventInvalidatesCatalog() {
    let environment = AppEnvironment.preview()
    environment.machines.onHarnessAuthChanged?("local")
    #expect(environment.harnessCatalogRevision(for: "local") == 1)
    #expect(environment.harnessCatalogRevision(for: "remote") == 0)
  }

  @Test("Fleet-synced shared accounts invalidate every machine's catalog")
  func sharedAccountsNamespaceInvalidatesCatalog() {
    let environment = AppEnvironment.preview()
    let before = environment.machines.allMachines.map {
      environment.harnessCatalogRevision(for: $0.id)
    }
    environment.applySyncedNamespace("harness-shared-accounts")
    for (machine, revision) in zip(environment.machines.allMachines, before) {
      #expect(environment.harnessCatalogRevision(for: machine.id) == revision + 1)
    }
  }

  @Test("Importable sessions are scoped to the folder and exclude known ones")
  func importableSessionsScopedToFolder() async {
    let environment = AppEnvironment.preview(seedProjects: [])

    let found = await environment.findImportableSessions(
      for: URL(fileURLWithPath: "/Users/me/src/website"),
      serverId: "local"
    )
    #expect(found.map(\.info.sessionId) == ["ext-1", "ext-1"])
    #expect(found.allSatisfy { $0.info.cwd == "/Users/me/src/website" })

    let project = environment.projectList.addProject(
      folderURL: URL(fileURLWithPath: "/Users/me/src/website"), serverId: "local"
    )
    environment.importSessions(found, into: project)
    #expect(environment.settings.importExternalSessions)
    let remaining = await environment.findImportableSessions(
      for: URL(fileURLWithPath: "/Users/me/src/website"),
      serverId: "local"
    )
    #expect(remaining.isEmpty)
  }

  private func environmentWithWorkspace(
    _ path: String, sessions titles: [String]
  ) async -> (AppEnvironment, Workspace, [ChatSession]) {
    let project = Project.fromFolder(URL(fileURLWithPath: path))
    let sessions = titles.map { ChatSession(projectId: project.id, harnessId: "codex", title: $0) }
    let environment = AppEnvironment.preview(seedProjects: [], seedSessions: [])
    var group = PaneGroupState.centerInitial(sessionId: sessions[0].id)
    for session in sessions.dropFirst() { group.addChatPane(sessionId: session.id, name: session.title) }
    let workspace = Workspace(
      name: project.name, rootDirectory: project.folderURL.path, serverId: "local", projectId: project.id,
      centerTree: .leaf(group), isServerSynced: true)
    await environment.navigationStore.install(projects: [project], sessions: sessions, workspaces: [workspace])
    return (environment, workspace, sessions)
  }

  @Test("Closing the last chat leaves the workspace live on its New Tab page")
  func closingFinalChatKeepsWorkspaceLive() async {
    let (environment, workspace, sessions) = await environmentWithWorkspace(
      "/tmp/archive-workspace", sessions: ["First", "Second"])
    let (first, second) = (sessions[0], sessions[1])
    #expect(environment.workspaces.workspaceId(forSession: first.id) == workspace.id)

    environment.closeSession(first)
    let afterFirst = environment.workspaces.workspace(id: workspace.id)
    #expect(afterFirst?.isArchived == false)
    #expect(afterFirst?.pane(containingChat: first.id) == nil)
    #expect(afterFirst?.pane(containingChat: second.id) != nil)

    environment.closeSession(second)
    let afterFinal = environment.workspaces.workspace(id: workspace.id)
    #expect(afterFinal?.isArchived == false)
    #expect(afterFinal?.pane(containingChat: second.id) == nil)
    #expect(afterFinal?.centerTree.allGroups[0].state.selectedPane?.kind == .newTab)
    #expect(environment.projectList.sessions.count == 2)
  }

  @Test("Archiving a workspace hides it without touching its chats")
  func archivingWorkspaceHidesIt() async throws {
    let (environment, workspace, sessions) = await environmentWithWorkspace(
      "/tmp/archive-workspace", sessions: ["Chat"])

    environment.archiveWorkspace(try #require(environment.workspaces.workspace(id: workspace.id)))

    #expect(environment.workspaces.workspace(id: workspace.id)?.isArchived == true)
    #expect(environment.workspaces.workspace(id: workspace.id)?.pane(containingChat: sessions[0].id) != nil)
    #expect(
      environment.navigationStore.pendingIntents.map(\.intent) == [
        .setWorkspaceArchived(workspaceId: workspace.id, isArchived: true)
      ])
  }

  @Test("Restoring a workspace clears its archived flag")
  func unarchivingWorkspaceRestoresIt() async throws {
    let (environment, workspace, _) = await environmentWithWorkspace(
      "/tmp/unarchive-workspace", sessions: ["Chat"])

    environment.archiveWorkspace(try #require(environment.workspaces.workspace(id: workspace.id)))
    #expect(environment.workspaces.workspace(id: workspace.id)?.isArchived == true)

    let archived = try #require(environment.workspaces.workspace(id: workspace.id))
    environment.unarchiveWorkspace(archived)

    let restored = environment.workspaces.workspace(id: workspace.id)
    #expect(restored?.isArchived == false)
    #expect(restored?.id == workspace.id)
    #expect(restored?.name == workspace.name)
    #expect(restored?.centerTabs == archived.centerTabs)
  }

  @Test("Archiving a draft workspace discards it; the server never had it")
  func archivingDraftDiscardsIt() {
    let project = Project.fromFolder(URL(fileURLWithPath: "/tmp/draft-workspace"))
    let session = ChatSession(projectId: project.id, harnessId: "codex", title: "Chat")
    let environment = AppEnvironment.preview(seedProjects: [project], seedSessions: [session])
    let draft = environment.workspaces.ensureWorkspace(
      for: WorkspaceSessionSeed(
        sessionId: session.id, initialName: project.name, serverId: session.serverId,
        projectId: session.projectId, rootDirectory: project.folderURL.path),
      legacyGroups: nil)
    #expect(draft.isDraft)

    environment.archiveWorkspace(draft)

    #expect(environment.workspaces.workspace(id: draft.id) == nil)
    #expect(
      !environment.navigationStore.pendingIntents.contains { entry in
        if case .setWorkspaceArchived = entry.intent { return true }
        return false
      })
  }

  @Test("A No project chat lists its project before the machine has made the folder, and adopts the folder once made")
  func noProjectChatListsItsExpectedProject() {
    let environment = AppEnvironment.preview(seedProjects: [], seedSessions: [])
    let expected = Project.scratchAwaitingFolder(serverId: "local")
    let session = environment.projectList.newSession(in: expected, title: "Fix the build", syncToServer: false)
    func listed() -> Project? { environment.projectList.projects.first { $0.id == expected.id } }

    #expect(listed()?.awaitsScratchFolder == true)
    #expect(expected.initialWorkspaceName(startedBy: session) == "Fix the build")

    var made = Project.fromFolder(URL(fileURLWithPath: "/tmp/workspaces/burrito"), id: expected.id)
    made.isScratch = true
    environment.projectList.registerServerProject(made)

    #expect(listed()?.folderURL.path == "/tmp/workspaces/burrito")
    #expect(made.initialWorkspaceName(startedBy: session) == "burrito")
  }

  @Test("Archiving a chat whose setup never reached the machine keeps it gone")
  func archivingUnstartedChatStaysArchived() {
    let project = Project.fromFolder(URL(fileURLWithPath: "/tmp/unstarted-chat"))
    let environment = AppEnvironment.preview(seedProjects: [project], seedSessions: [])
    let session = environment.projectList.newSession(in: project, title: "Stuck", syncToServer: false)
    let seed = WorkspaceSessionSeed(
      sessionId: session.id, initialName: project.name, serverId: session.serverId,
      projectId: session.projectId, rootDirectory: project.folderURL.path)
    let draft = environment.workspaces.ensureWorkspace(for: seed, legacyGroups: nil)

    environment.archiveWorkspace(draft)

    #expect(environment.projectList.session(session.id, serverId: session.serverId) == nil)
    #expect(!environment.navigationStore.pendingIntents.contains { $0.intent.expectedSessionId == session.id })
    #expect(environment.workspaces.workspaceId(forSession: session.id) == nil)
  }

  @Test("A server's update request installs the app update without waiting for a window")
  func updateRequestInstallsAppUpdate() async throws {
    let localServer = StubLocalServer()
    let appUpdate = AppUpdateModel(currentVersion: "1.0")
    let installed = TestSignal()
    appUpdate.unattendedInstallHandler = { installed.signal() }
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()),
      settings: AppSettingsModel(store: InMemoryStore()),
      localServer: localServer,
      appUpdate: appUpdate
    )

    let requestUpdate = try #require(localServer.onUpdateRequested)
    requestUpdate()

    await installed.wait()
    #expect(installed.value == 1)
    withExtendedLifetime(environment) {}
  }
}
