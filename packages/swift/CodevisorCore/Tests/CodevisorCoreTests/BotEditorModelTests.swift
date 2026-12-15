import ACPKit
import CodevisorTestSupport
import ConcurrencyExtras
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("BotEditorModel")
struct BotEditorModelTests {
  private static let crowned = ServerBotMascot(color: "sky", hat: "crown", eyewear: "none")
  private static let newer = ServerBotMascot(
    color: "ultraviolet", hat: "jetpack", hatColor: "red", eyewear: "goggles", eyewearColor: "holographic")
  private static let newerFallback = ServerBotMascot(color: "sunny", hat: "none", eyewear: "goggles")

  @Test("Editing a bot starts from its name and mascot and only needs a name to save")
  func editingNeedsOnlyAName() throws {
    let environment = AppEnvironment.preview(seedProjects: [], seedSessions: [])
    let bot = try #require(
      Bot(serverId: CodevisorMachine.local.id, record: .fixture(name: "Helper", mascot: Self.crowned)))
    let editor = BotEditorModel(target: .edit(bot), environment: environment)

    #expect(editor.name == "Helper")
    #expect(editor.mascot == Self.crowned)
    #expect(editor.canSave)
    editor.name = "   "
    #expect(!editor.canSave)
  }

  @Test("Add Project lists the composer's git projects not yet on the bot, wherever they live, in one list")
  func addProjectListsComposerProjects() throws {
    let shared = checkout("app", on: [CodevisorMachine.local.id, "remote-b"])
    let elsewhere = checkout("api", on: ["remote-b"])
    let plainFolder = checkout("notes", on: ["remote-c"], isGit: false)
    let environment = AppEnvironment.preview(seedProjects: shared + elsewhere + plainFolder, seedSessions: [])
    let composerOrder = environment.projectList.fleetActiveProjectGroupsByWorkspaceRecency([]).map(\.name)

    let empty = try editor(of: .fixture(), in: environment)
    #expect(empty.addableProjectGroups.map(\.name) == composerOrder.filter { ["app", "api"].contains($0) })

    let withApp = try editor(of: .fixture(projectIds: [shared[0].id]), in: environment)
    #expect(withApp.addableProjectGroups.map(\.name) == ["api"])
  }

  private func editor(of record: ServerBot, in environment: AppEnvironment) throws -> BotEditorModel {
    let bot = try #require(Bot(serverId: CodevisorMachine.local.id, record: record))
    return BotEditorModel(target: .edit(bot), environment: environment)
  }

  private func checkout(_ name: String, on serverIds: [String], isGit: Bool = true) -> [Project] {
    serverIds.map { serverId in
      let id = UUID()
      return Project(
        id: id, serverId: serverId, name: name,
        locations: [
          ProjectLocation(projectId: id, serverId: serverId, folderPath: "/src/\(name)", isGitRepository: isGit)
        ],
        repoUrl: "git@github.com:acme/\(name).git", repoKey: "github.com/acme/\(name)")
    }
  }

  @Test("A new bot starts from the next color for its machine's bots, with no machine connected")
  func newBotStartsFromTheNextColor() async throws {
    let disconnected = BotEditorModel(
      target: .create, environment: makeEnvironment(SyncFakeServerClient(projects: [], sessions: [])))
    let second = BotEditorModel(target: .create, environment: await connected(to: [.fixture()]).0)

    #expect(disconnected.mascot == ServerBotMascot(color: "sunny", hat: "none", eyewear: "none"))
    #expect(second.mascot == ServerBotMascot(color: "mint", hat: "none", eyewear: "none"))
  }

  @Test("An edited bot saves the mascot picked")
  func editedBotSavesThePickedMascot() async throws {
    let (editor, fake) = try await editedBot(projectIds: [], mascot: Self.crowned)
    #expect(editor.mascot == Self.crowned)

    editor.mascot.hat = "none"
    #expect(await editor.save())
    #expect(try await fake.listBots().first?.mascot?.hat == "none")
  }

  @Test("A look with parts this app doesn't know opens and saves as the fallback this app draws")
  func unknownPartsOpenAsTheFallback() async throws {
    let (editor, fake) = try await editedBot(projectIds: [], mascot: Self.newer)
    #expect(editor.mascot == Self.newerFallback)

    editor.name = "Renamed"
    #expect(await editor.save())
    #expect(try await fake.listBots().first?.mascot == Self.newerFallback)
  }

  private func makeEnvironment(_ fake: SyncFakeServerClient) -> AppEnvironment {
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()),
      settings: AppSettingsModel(store: InMemoryStore()),
      machineStore: InMemoryStore(),
      harnessService: PreviewHarnessService(),
      machineClientFactory: { _ in fake }
    )
    environment.machines.markReady(for: CodevisorMachine.local.id)
    return environment
  }

  private func editedBot(
    projectIds: [UUID],
    mascot: ServerBotMascot? = nil
  ) async throws -> (BotEditorModel, SyncFakeServerClient) {
    let (environment, fake) = await connected(to: [.fixture(projectIds: projectIds, mascot: mascot)])
    let bot = try #require(environment.bots.bots.first)
    return (BotEditorModel(target: .edit(bot), environment: environment), fake)
  }

  private func connected(to bots: [ServerBot]) async -> (AppEnvironment, SyncFakeServerClient) {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.setBots(bots)
    let environment = makeEnvironment(fake)
    await environment.machines.refreshStatus(for: CodevisorMachine.local.id)
    await environment.bots.refresh(serverId: CodevisorMachine.local.id)
    return (environment, fake)
  }

  @Test("Editing a bot adds and removes projects on its machine right away")
  func editingChangesProjectsOnTheMachine() async throws {
    let first = UUID()
    let second = UUID()
    let (editor, fake) = try await editedBot(projectIds: [first])

    await editor.addProject(second)
    #expect(editor.projectIds == [first, second])
    #expect(try await fake.listBots().first?.projects.count == 2)
    await editor.removeProject(first)
    #expect(editor.projectIds == [second])

    fake.botProjectError = CodevisorServerClientError.invalidResponse
    await editor.addProject(first)
    #expect(editor.projectIds == [second])
    #expect(editor.errorMessage != nil)
    #expect(editor.changingProjectIds.isEmpty)
  }

  @Test("A new project joins the bot when its machine says it is a git repo, before the local list catches up")
  func newProjectsTrustTheMachine() async throws {
    let (editor, fake) = try await editedBot(projectIds: [UUID()])
    let cloned = localFolder("cloned")
    let plain = localFolder("plain")
    fake.setProjects([serverProject(cloned, isGit: false), serverProject(plain, isGit: false)])
    fake.listedProjects = [serverProject(cloned, isGit: true), serverProject(plain, isGit: false)]

    await editor.addNewProject(cloned)
    #expect(editor.projectIds.contains(cloned.id))
    #expect(editor.errorMessage == nil)

    await editor.addNewProject(plain)
    #expect(!editor.projectIds.contains(plain.id))
    #expect(editor.errorMessage == "plain isn't a git repository, so a bot can't use it.")
  }

  private func localFolder(_ name: String) -> Project {
    Project.fromFolder(URL(fileURLWithPath: "/src/\(name)"), serverId: CodevisorMachine.local.id)
  }

  private func serverProject(_ project: Project, isGit: Bool) -> ServerProject {
    let createdAt = "2026-11-02T12:00:00.000Z"
    return ServerProject(
      id: project.id.uuidString, name: project.name, origin: .codevisor, createdAt: createdAt,
      locations: [
        ServerProjectLocation(
          id: UUID().uuidString, projectId: project.id.uuidString, serverId: project.serverId,
          folderPath: project.folderURL.path, createdAt: createdAt, isGitRepository: isGit)
      ])
  }

  @Test("A new bot skips projects and saves without one")
  func newBotsSaveWithoutProjects() async {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [Self.readyHarness]) }
    let environment = makeEnvironment(fake)
    await environment.machines.refreshStatus(for: CodevisorMachine.local.id)
    let editor = BotEditorModel(target: .create, environment: environment)
    editor.serverId = CodevisorMachine.local.id
    editor.name = "Helper"

    await editor.loadModels()

    #expect(!editor.showsProjects)
    #expect(editor.projectIds.isEmpty)
    #expect(editor.canSave)
  }

  @Test("Editing a bot can remove its last project")
  func editingDropsTheLastProject() async throws {
    let project = UUID()
    let (editor, fake) = try await editedBot(projectIds: [project])

    #expect(editor.showsProjects)
    #expect(editor.canRemoveProject(project))
    await editor.removeProject(project)

    #expect(editor.projectIds.isEmpty)
    #expect(try await fake.listBots().first?.projects.isEmpty == true)
  }

  nonisolated static let readyHarness = ServerHarnessCapability(
    harness: ServerHarness(
      id: "codex", name: "Codex", symbolName: "sparkle", source: "registry", launchKind: "executable",
      enabled: true, readiness: ServerHarnessReadiness(state: "ready", detail: nil)),
    modes: nil,
    configOptions: [
      SessionConfigOption(
        id: "model", name: "Model", category: SessionConfigOption.Category.model, currentValue: "gpt-5",
        options: [SessionConfigSelectOption(value: "gpt-5", name: "GPT-5")])
    ]
  )

  @Test("Forking a bot starts from its mascot, keeps its machine and projects, and sends the model and agent move")
  func forkingSendsModelAndAgentMove() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [Self.readyHarness]) }
    fake.setBots([.fixture(name: "Helper", projectIds: [UUID()], mascot: Self.crowned)])
    let sent = LockIsolated<(String, ServerForkBotRequest)?>(nil)
    fake.botForkHandler = { id, request in
      sent.setValue((id, request))
      return .fixture(name: request.name)
    }
    let environment = makeEnvironment(fake)
    await environment.machines.refreshStatus(for: CodevisorMachine.local.id)
    await environment.bots.refresh(serverId: CodevisorMachine.local.id)
    let bot = try #require(environment.bots.bots.first)
    let editor = BotEditorModel(target: .fork(bot), environment: environment)

    await editor.loadModels()
    editor.movesAgents = false

    #expect(editor.name == "Helper (fork)")
    #expect(editor.mascot == Self.crowned)
    #expect(!editor.showsProjects)
    #expect(editor.canChangeMachine)
    #expect(editor.serverId == bot.serverId)
    #expect(await editor.save())
    #expect(sent.value?.0 == bot.record.id)
    #expect(sent.value?.1.harnessId == "codex")
    #expect(sent.value?.1.moveAgents == false)
    #expect(sent.value?.1.mascot == Self.crowned)
    #expect(editor.createdBot?.name == "Helper (fork)")
  }

  @Test("Forking onto another machine signs in where a project can't be cloned, then forks there")
  func forkingOntoAnotherMachine() async throws {
    let remote = accountMachine("remote-a", name: "Studio")
    let projectId = UUID()
    let (local, studio) = (forkingMachine(projects: [widgetProject(projectId)]), forkingMachine())
    local.setBots([.fixture(name: "Helper", projectIds: [projectId])])
    studio.configureInfoId("studio-server")
    let access = LockIsolated(ServerProjectCloneAccess(ok: false, code: "auth_failed"))
    studio.cloneAccessHandler = { _ in access.value }
    let sent = LockIsolated<ServerForkBotRequest?>(nil)
    local.botForkHandler = { _, request in
      sent.setValue(request)
      return .fixture(name: request.name)
    }
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()),
      settings: AppSettingsModel(store: InMemoryStore()),
      machineStore: InMemoryStore(),
      harnessService: PreviewHarnessService(),
      machineClientFactory: { $0.id == remote.id ? studio : local }
    )
    signIn(environment.machines, machines: [remote])
    await environment.machines.refreshStatus(for: CodevisorMachine.local.id)
    await environment.machines.refreshStatus(for: remote.id)
    await environment.projectList.refreshFromServer(serverId: CodevisorMachine.local.id, client: local)
    await environment.bots.refresh(serverId: CodevisorMachine.local.id)
    let bot = try #require(environment.bots.bots.first)
    let editor = BotEditorModel(target: .fork(bot), environment: environment)

    editor.serverId = remote.id
    await editor.loadModels()
    let forkedRightAway = await editor.save()
    let signInPhase = editor.projectSetup.setup?.phase
    access.setValue(ServerProjectCloneAccess(ok: true))
    editor.projectSetup.setup?.retry()
    await awaitObserved { editor.createdBot != nil }

    #expect(editor.canChangeMachine)
    #expect(editor.machines.map(\.id).contains(remote.id))
    #expect(!forkedRightAway)
    guard case .signingIn = signInPhase else {
      Issue.record("Expected GitHub sign-in before forking, got \(String(describing: signInPhase))")
      return
    }
    #expect(sent.value?.toMachine == "studio-server")
    #expect(editor.createdBot?.serverId == remote.id)
  }

  private func forkingMachine(projects: [ServerProject] = []) -> SyncFakeServerClient {
    let fake = SyncFakeServerClient(projects: projects, sessions: [])
    fake.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [Self.readyHarness]) }
    return fake
  }

  private func widgetProject(_ id: UUID) -> ServerProject {
    let projectId = id.uuidString.lowercased()
    return ServerProject(
      id: projectId, name: "widget", origin: .codevisor, createdAt: "2026-11-13T12:00:00.000Z",
      locations: [
        ServerProjectLocation(
          id: "location", projectId: projectId, serverId: "local", folderPath: "/src/widget",
          createdAt: "2026-11-13T12:00:00.000Z", isGitRepository: true)
      ],
      repoUrl: "https://github.com/acme/widget.git")
  }
}
