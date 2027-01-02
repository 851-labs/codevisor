import ACPKit
import CodevisorCloud
import CodevisorTestSupport
import ConcurrencyExtras
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Bots in sandboxes", .timeLimit(.minutes(1)))
struct BotSandboxTests {
  @Test("A sandbox profile creates one bot on a new machine and retries just the workspace link")
  func createsSandboxBot() async throws {
    let sandbox = accountMachine("new-box")
    let local = SyncFakeServerClient(projects: [], sessions: [])
    let remote = SyncFakeServerClient(projects: [], sessions: [])
    remote.configureInfoId("sandbox-server")
    let environment = makeEnvironment(local, sandbox: sandbox, remote: remote)
    let request = LockIsolated<ServerSandboxRequest?>(nil)
    local.sandboxCreateHandler = { input in
      request.setValue(input)
      return ServerSandbox(id: input.id, vendor: "tart", name: "Test", state: "ready", deviceId: "new-box")
    }
    let claims = LockIsolated<[UUID]>([])
    local.sandboxClaimHandler = { id, workspace in
      claims.withValue { $0.append(workspace) }
      if claims.value.count == 1 { throw URLError(.timedOut) }
      return ServerSandbox(id: id, vendor: "tart", name: "Test", state: "ready", workspaceId: workspace.uuidString)
    }
    let workspace = UUID()
    remote.botCreateHandler = { input in
      #expect(input.configSelections?["model"] == "gpt-5")
      return .fixture(name: input.name, workspaceId: workspace)
    }
    let editor = try await newSandboxEditor(environment)

    #expect(request.value == nil)
    #expect(!editor.machines.contains { $0.id == sandbox.id })
    #expect(await editor.save() == false)
    #expect(editor.needsWorkspaceLink)
    #expect(await editor.save())
    #expect(editor.createdBot?.serverId == sandbox.id)
    #expect(request.value?.profileId == "profile")
    #expect(request.value?.harnessId == "codex")
    #expect(claims.value == [workspace, workspace])
    #expect(try await local.sandboxes().count == 1)
    #expect(try await remote.listBots().map(\.name) == ["Helper"])
    #expect(try await local.listBots().isEmpty)
  }

  @Test("Full profiles block saving, failed starts clean up, and switching back creates locally")
  func sandboxRecovery() async throws {
    let local = SyncFakeServerClient(projects: [], sessions: [])
    local.sandboxCreateHandler = { request in
      ServerSandbox(id: request.id, vendor: "tart", name: "Box", state: "failed", error: "Boot failed")
    }
    local.botCreateHandler = { .fixture(name: $0.name) }
    let environment = makeEnvironment(local)
    local.sandboxAvailabilityList = [.init(profileId: "profile", disabledReason: "No room", full: true)]
    let editor = try await newSandboxEditor(environment)
    #expect(!editor.canSave)
    #expect(editor.sandboxNotice?.contains("No room") == true)

    local.sandboxAvailabilityList = []
    await environment.loadSandboxProfiles(onMachine: editor.serverId)
    #expect(await editor.save() == false)
    #expect(editor.errorMessage == "Boot failed")
    #expect(try await local.sandboxes().isEmpty)
    #expect(try await local.listBots().isEmpty)

    editor.selectMachine(CodevisorMachine.local.id)
    #expect(await editor.save())
    #expect(editor.createdBot?.serverId == CodevisorMachine.local.id)
  }

  @Test("A fork targets the fresh sandbox’s server ID and never reuses its source sandbox")
  func forkSandboxBot() async throws {
    let sandbox = accountMachine("new-box")
    let local = SyncFakeServerClient(projects: [], sessions: [])
    let remote = SyncFakeServerClient(projects: [], sessions: [])
    remote.configureInfoId("box-server")
    let environment = makeEnvironment(local, sandbox: sandbox, remote: remote)
    await environment.machines.refreshStatus(for: sandbox.id)
    let existing = try #require(Bot(serverId: sandbox.id, record: .fixture()))
    let fork = BotEditorModel(target: .fork(existing), environment: environment)
    #expect(fork.serverId == CodevisorMachine.local.id)

    let source = try #require(Bot(serverId: CodevisorMachine.local.id, record: .fixture()))
    let editor = try await newSandboxEditor(environment, target: .fork(source))
    local.sandboxCreateHandler = { input in
      ServerSandbox(id: input.id, vendor: "tart", name: "Test", state: "ready", deviceId: "new-box")
    }
    local.botForkHandler = { _, request in
      #expect(request.toMachine == "box-server")
      return .fixture(name: request.name)
    }
    local.sandboxClaimHandler = { id, workspace in
      ServerSandbox(id: id, vendor: "tart", name: "Test", state: "ready", workspaceId: workspace.uuidString)
    }
    #expect(await editor.save())
    #expect(editor.createdBot?.serverId == sandbox.id)
  }

  @Test("Deleting a bot deletes only the sandbox linked to its workspace and device, and its chats aren't wanted")
  func deletesLinkedSandbox() async throws {
    let fixture = try await sandboxBot()

    try await fixture.environment.machines.retireSandbox(forDeletedWorkspace: UUID(), on: fixture.bot.serverId)
    #expect(try await fixture.owner.sandboxes().count == 2)
    let failure = await fixture.environment.deleteBot(fixture.bot, reportingTo: fixture.reporter)

    #expect(failure == nil)
    #expect(try await fixture.owner.sandboxes().map(\.id) == ["other"])
    #expect(fixture.owner.sandboxesDestroyedWithChats == ["new-box"])
    #expect(fixture.reporter.entries.isEmpty)
  }

  @Test("A sandbox its provider refuses to delete after the request was accepted is said as well")
  func sandboxRefusedLater() async throws {
    let fixture = try await sandboxBot()
    fixture.owner.sandboxRefusal = "It still runs and can cost money. Codevisor tries again every hour."

    let failure = try #require(await fixture.environment.deleteBot(fixture.bot, reportingTo: fixture.reporter))

    #expect(failure.message == fixture.owner.sandboxRefusal)
    #expect(fixture.reporter.entries.map(\.title) == [failure.title])
  }

  @Test("A sandbox that can't be deleted is said until the person closes it, and the bot is gone all the same")
  func sandboxRemains() async throws {
    let fixture = try await sandboxBot()
    fixture.owner.sandboxDestroyError = CodevisorServerClientError.httpStatus(
      409, #"{"error":"Box: destroying it failed"}"#)

    let failure = try #require(await fixture.environment.deleteBot(fixture.bot, reportingTo: fixture.reporter))

    #expect(failure.title == "\(fixture.bot.name) is deleted, but its sandbox isn’t")
    #expect(failure.message.hasSuffix("Box: destroying it failed"))
    #expect(fixture.reporter.entries.map(\.message) == [failure.message])
    #expect(fixture.environment.bots.bots.isEmpty)
  }

  private func sandboxBot() async throws -> (
    environment: AppEnvironment, owner: SyncFakeServerClient, bot: Bot, reporter: ErrorReporter
  ) {
    let sandbox = accountMachine("new-box")
    let owner = SyncFakeServerClient(projects: [], sessions: [])
    owner.configureInfoCloudDeviceId("owner")
    let remote = SyncFakeServerClient(projects: [], sessions: [])
    remote.botCreateHandler = { .fixture(name: $0.name) }
    let environment = makeEnvironment(owner, sandbox: sandbox, remote: remote)
    environment.machines.sandboxDeletionLooks = [.zero, .zero, .zero]
    await environment.machines.refreshStatus(for: CodevisorMachine.local.id)
    let bot = try await environment.bots.create(
      ServerCreateBotRequest(name: "Helper", symbolName: "ant", harnessId: "codex", projectIds: []), on: sandbox.id)
    owner.sandboxCreateHandler = { request in
      ServerSandbox(
        id: request.id, vendor: "tart", name: "Box", state: "ready",
        deviceId: request.id, workspaceId: bot.workspaceId.uuidString)
    }
    for device in ["other", "new-box"] {
      _ = try await owner.createSandbox(
        ServerSandboxRequest(
          id: device, profileId: "profile", projectId: UUID(), workspaceId: bot.workspaceId, harnessId: "codex"))
    }
    return (environment, owner, bot, ErrorReporter())
  }

  @Test("Cancelling a pending sandbox tears it down without creating a bot")
  func cancelSandbox() async throws {
    let local = SyncFakeServerClient(projects: [], sessions: [])
    let started = TestSignal()
    let finish = TestSignal()
    local.sandboxCreateHandler = { request in
      started.signal()
      await finish.wait()
      return ServerSandbox(id: request.id, vendor: "tart", name: "Box", state: "creating")
    }
    let editor = try await newSandboxEditor(makeEnvironment(local))
    let save = Task { await editor.save() }
    await started.wait()
    #expect(editor.canCancel)
    editor.cancelStartup()
    finish.signal()
    #expect(await save.value == false)
    #expect(try await local.sandboxes().isEmpty)
    #expect(editor.createdBot == nil)
  }

  private func newSandboxEditor(
    _ environment: AppEnvironment, target: BotEditorTarget = .create
  ) async throws -> BotEditorModel {
    let editor = BotEditorModel(target: target, environment: environment)
    editor.name = "Helper"
    await editor.loadModels()
    await environment.loadSandboxProfiles(onMachine: editor.serverId)
    let choice = try #require(editor.sandboxChoices.first)
    editor.selectSandbox(choice.id)
    return editor
  }

  private func makeEnvironment(
    _ fake: SyncFakeServerClient, sandbox: CodevisorMachine? = nil, remote: SyncFakeServerClient? = nil
  ) -> AppEnvironment {
    fake.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [BotEditorModelTests.readyHarness]) }
    fake.sandboxProfilesList = [.init(id: "profile", name: "Test", vendor: "tart")]
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()),
      settings: AppSettingsModel(store: InMemoryStore()),
      machineStore: InMemoryStore(),
      harnessService: PreviewHarnessService(),
      machineClientFactory: { machine in
        if machine.id == sandbox?.id, let remote { return remote }
        return fake
      }
    )
    if let sandbox {
      remote?.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [BotEditorModelTests.readyHarness]) }
      let provider = signIn(environment.machines, machines: [sandbox])
      provider.cloudMachines[0].ephemeral = CloudEphemeralOrigin(provider: "tart", ownerDeviceId: "owner")
    }
    environment.machines.markReady(for: CodevisorMachine.local.id)
    return environment
  }
}
