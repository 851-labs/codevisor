import CodevisorCloud
import Foundation
import Testing
import CodevisorTestSupport

@testable import CodevisorCore

@MainActor
@Suite("BotListModel", .timeLimit(.minutes(1)))
struct BotListModelTests {
  private func makeModel(
    features: [String]? = ["bots-v1"],
    bots: [ServerBot] = []
  ) async -> (BotListModel, MachineController, SyncFakeServerClient, NavigationFixture) {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureInfoFeatures(features)
    fake.setBots(bots)
    let navigation = NavigationFixture()
    let controller = MachineController(
      store: InMemoryStore(),
      projectList: navigation.projectList,
      workspaceSync: navigation.workspaceSync,
      clientFactory: { _ in fake }
    )
    await controller.refreshStatus(for: CodevisorMachine.local.id)
    return (BotListModel(machines: controller), controller, fake, navigation)
  }

  @Test("Bots load from machines that support them and refresh on bot events")
  func loadsAndRefreshesOnEvents() async throws {
    let first = ServerBot.fixture(name: "First")
    let (model, controller, fake, _) = await makeModel(bots: [first])
    controller.onBotsChanged = { serverId in Task { await model.refresh(serverId: serverId) } }

    await model.refresh(serverId: CodevisorMachine.local.id)
    #expect(model.bots.map(\.name) == ["First"])
    let bot = try #require(model.bots.first)
    #expect(model.bot(serverId: CodevisorMachine.local.id, id: bot.id) == bot)
    #expect(model.bot(forSession: bot.sessionId, serverId: CodevisorMachine.local.id) == bot)

    await controller.refreshNavigationState(for: CodevisorMachine.local.id)
    fake.setBots([first, .fixture(name: "Second")])
    fake.emit(kind: "bot.updated", subjectId: first.id)

    await awaitObserved { model.bots.count == 2 }
    #expect(model.bots.map(\.name) == ["First", "Second"])
  }

  @Test("The bots seen last launch are listed before any machine has answered")
  func savedBotsShowAtLaunch() async throws {
    let saved = InMemoryStore()
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureInfoFeatures(["bots-v1"])
    fake.setBots([.fixture(name: "Remembered")])
    let lastLaunch = MachineController(
      store: InMemoryStore(), projectList: ProjectListModel.fixture(), clientFactory: { _ in fake })
    await lastLaunch.refreshStatus(for: CodevisorMachine.local.id)
    await BotListModel(machines: lastLaunch, store: saved).refresh(serverId: CodevisorMachine.local.id)
    PersistenceEncoding.drain()

    let thisLaunch = MachineController(
      store: InMemoryStore(), projectList: ProjectListModel.fixture(), clientFactory: { _ in fake })
    let model = BotListModel(machines: thisLaunch, store: saved)
    #expect(model.bots.map(\.name) == ["Remembered"])

    await model.refresh(serverId: CodevisorMachine.local.id)
    #expect(model.bots.map(\.name) == ["Remembered"])

    fake.setBots([])
    await thisLaunch.refreshStatus(for: CodevisorMachine.local.id)
    await model.refresh(serverId: CodevisorMachine.local.id)
    #expect(model.bots.isEmpty)
  }

  @Test("A bot reachable through two machine entries for the same server is listed once")
  func sameServerListsOnce() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureInfoFeatures(["bots-v1"])
    fake.setBots([.fixture(name: "Shared")])
    let twin = accountMachine("local-twin")
    let controller = MachineController(
      store: InMemoryStore(),
      projectList: ProjectListModel.fixture(),
      clientFactory: { _ in fake }
    )
    _ = signIn(controller, machines: [twin])
    let model = BotListModel(machines: controller)
    for machineId in [CodevisorMachine.local.id, twin.id] {
      await controller.refreshStatus(for: machineId)
      await model.refresh(serverId: machineId)
    }

    #expect(controller.allMachines.map(\.id) == [CodevisorMachine.local.id, twin.id])
    #expect(model.bots.map(\.serverId) == [CodevisorMachine.local.id])
    #expect(model.botMachines.map(\.id) == [CodevisorMachine.local.id])
  }

  @Test("Sandbox bots stay in the list but their machines are never offered as destinations")
  func sandboxBotsAreVisibleWithoutOfferingTheirMachines() async {
    let sandbox = accountMachine("sandbox")
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureInfoId("sandbox-server")
    fake.setBots([.fixture(name: "Helper")])
    let controller = MachineController(
      store: InMemoryStore(), projectList: ProjectListModel.fixture(), clientFactory: { _ in fake })
    let provider = signIn(controller, machines: [sandbox])
    provider.cloudMachines[0].ephemeral = CloudEphemeralOrigin(provider: "e2b", ownerDeviceId: "owner")
    let model = BotListModel(machines: controller)

    await controller.refreshStatus(for: sandbox.id)
    await model.refresh(serverId: sandbox.id)

    #expect(model.bots.map(\.serverId) == [sandbox.id])
    #expect(model.botMachines.map(\.id) == [CodevisorMachine.local.id])
  }

  @Test("Creating a bot returns once its workspace is in navigation")
  func createWaitsForNavigation() async throws {
    let (model, _, fake, navigation) = await makeModel()
    let projectId = UUID()
    let workspaceId = UUID()
    fake.botCreateHandler = { request in
      fake.setProjects([
        ServerProject(
          id: projectId.uuidString,
          name: request.name,
          origin: .codevisor,
          createdAt: "2026-10-15T00:00:00.000Z",
          locations: [],
          isBot: true
        )
      ])
      fake.setWorkspaces([
        ServerWorkspace(
          id: workspaceId.uuidString,
          serverId: "local",
          projectId: projectId.uuidString,
          name: request.name,
          hasCustomName: false,
          rootDirectory: "/tmp/codevisor/bots/helper",
          isArchived: false,
          archivedAt: nil,
          createdAt: "2026-10-15T00:00:00.000Z",
          updatedAt: nil
        )
      ])
      return .fixture(name: request.name, projectId: projectId, workspaceId: workspaceId)
    }

    let bot = try await model.create(
      ServerCreateBotRequest(name: "Helper", symbolName: "ant", harnessId: "codex", projectIds: ["p"]),
      on: CodevisorMachine.local.id
    )

    #expect(bot.workspaceId == workspaceId)
    #expect(navigation.store.workspaceEntries.entry(workspaceId).workspace != nil)
    #expect(model.bots.map(\.id) == [bot.id])
  }

  @Test("A bot the machine no longer reports is not listed or found by its workspace")
  func removedBotIsForgotten() async throws {
    let (model, _, fake, _) = await makeModel(bots: [.fixture(name: "First")])
    await model.refresh(serverId: CodevisorMachine.local.id)
    let bot = try #require(model.bots.first)
    #expect(model.bot(forWorkspace: bot.workspaceId, serverId: bot.serverId) == bot)

    fake.setBots([])
    await model.refresh(serverId: CodevisorMachine.local.id)

    #expect(model.bots.isEmpty)
    #expect(model.bot(forWorkspace: bot.workspaceId, serverId: bot.serverId) == nil)
  }
}
