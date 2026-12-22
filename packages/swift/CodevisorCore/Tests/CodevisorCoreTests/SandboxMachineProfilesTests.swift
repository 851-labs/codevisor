import CodevisorClient
import CodevisorCloud
import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Sandbox machines and the profiles they came from")
struct SandboxMachineProfilesTests {
  private let owner = accountMachine("owner")
  private let studioA = accountMachine("studio-a")
  private let studioB = accountMachine("studio-b")
  private let orphan = accountMachine("orphan")
  private let ownerFake = SandboxOwnerFakeServerClient(
    sandboxes: [
      ServerSandbox(
        id: "a", vendor: "tart", name: "Tart VM a", state: "ready", profileId: "studio", deviceId: "studio-a"),
      ServerSandbox(
        id: "b", vendor: "tart", name: "Tart VM b", state: "ready", profileId: "studio", deviceId: "studio-b",
        power: "paused"),
      ServerSandbox(id: "c", vendor: "e2b", name: "E2B c", state: "ready", profileId: "deleted", deviceId: "orphan"),
    ],
    profiles: [ServerSandboxProfile(id: "studio", name: "Studio VM", vendor: "tart")]
  )

  private func makeController() -> MachineController {
    let controller = MachineController(
      store: InMemoryStore(),
      projectList: ProjectListModel.fixture(),
      clientFactory: { [ownerFake] _ in ownerFake }
    )
    let provider = signIn(controller, machines: [owner, studioA, studioB, orphan])
    provider.cloudMachines = provider.cloudMachines.map(markingSandbox)
    return controller
  }

  @Test(
    "Sandboxes take their profile's current name from the Mac that owns them, and one whose profile is gone has none")
  func sandboxesResolveToProfiles() async {
    let controller = makeController()

    await controller.loadSandboxMachineProfiles()

    let studio = SandboxMachineProfile(id: "studio", name: "Studio VM", vendor: "tart")
    #expect(controller.sandboxProfile(forMachineId: studioA.id) == studio)
    #expect(controller.sandboxProfile(forMachineId: studioB.id) == studio)
    #expect(controller.sandboxProfile(forMachineId: orphan.id) == nil)
    #expect(controller.sandboxProfile(forMachineId: owner.id) == nil)
  }

  @Test("A sandbox names the Mac that owns it, so New Chat can start another from its profile there")
  func sandboxesNameTheirOwner() {
    let controller = makeController()

    #expect(controller.sandboxOwnerMachineId(forMachineId: studioA.id) == owner.id)
    #expect(controller.sandboxOwnerMachineId(forMachineId: owner.id) == nil)
  }

  @Test("An offline sandbox the owner says is paused reads as paused, and a running one as awake")
  func pausedSandboxesReadAsPaused() async {
    let controller = makeController()
    controller.markFailed(for: studioB.id, message: "offline")

    await controller.loadSandboxMachineProfiles()

    #expect(controller.sandboxPower(forMachineId: studioB.id) == SandboxMachinePower(sandboxId: "b", power: .paused))
    #expect(controller.sandboxPower(forMachineId: studioA.id) == nil)
  }

  @Test("A sandbox its owner just paused reads as paused even while it still looks connected")
  func justPausedSandboxReadsAsPaused() async {
    let controller = makeController()

    await controller.loadSandboxMachineProfiles()

    #expect(controller.availability(for: studioB.id) == .ready)
    #expect(controller.sandboxPower(forMachineId: studioB.id) == SandboxMachinePower(sandboxId: "b", power: .paused))
    await controller.refreshStatus(for: studioA.id)
    await controller.refreshStatus(for: studioB.id)
    let center = UpdateCenter(machines: controller, appUpdate: AppUpdateModel(currentVersion: "1"))
    await center.refresh(force: true)
    #expect(center.sandboxGroups.flatMap(\.servers).map(\.machineId) == [studioA.id])
    #expect(controller.serverUpdateInfo(for: studioB.id) == nil)
    #expect(ownerFake.wokenIds.isEmpty)
  }

  @Test("Updates separates two accounts at the same provider and excludes machines still being set up")
  func providerAccounts() async {
    let controller = makeController()
    defer { controller.stopEventSync() }
    let client = SandboxOwnerFakeServerClient(
      sandboxes: [
        .init(id: "a", vendor: "tart", name: "A", state: "ready", accountId: "first", deviceId: "studio-a"),
        .init(id: "b", vendor: "tart", name: "B", state: "ready", accountId: "second", deviceId: "studio-b"),
        .init(id: "c", vendor: "tart", name: "C", state: "syncing", accountId: "first", deviceId: "orphan"),
      ], profiles: [],
      providers: [
        .init(id: "first", vendor: "tart", label: "Office"),
        .init(id: "second", vendor: "tart", label: "Home"),
      ])
    await controller.sandboxMachineProfiles.load(from: [SandboxOwner(deviceId: "owner", client: client)])
    for machine in [studioA, studioB, orphan] { await controller.refreshStatus(for: machine.id) }
    let center = UpdateCenter(machines: controller, appUpdate: AppUpdateModel(currentVersion: "1"))
    #expect(center.sandboxGroups.map(\.title) == ["Tart · Home", "Tart · Office"])
    #expect(center.sandboxGroups.map(\.machineIds) == [[studioB.id], [studioA.id]])
  }

  @Test("A queued workspace archive wakes its paused host so the server can accept the change")
  func archiveOnPausedSandbox() async throws {
    let controller = makeController()
    let store = try #require(controller.navigationStore)
    controller.markFailed(for: studioB.id, message: "offline")
    let workspaceId = UUID()
    store.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "Later", hasCustomName: true), machineId: studioB.id)
    await controller.loadSandboxMachineProfiles()
    #expect(ownerFake.wokenIds.isEmpty)

    let before = controller.sandboxMachineProfilesLoadKey
    store.enqueue(.setWorkspaceArchived(workspaceId: workspaceId, isArchived: true), machineId: studioB.id)
    #expect(controller.sandboxMachineProfilesLoadKey != before)
    await controller.loadSandboxMachineProfiles()
    #expect(ownerFake.wokenIds == ["b"])
    #expect(store.pendingIntents.last?.state == .pending)
  }

  @Test("Waking a paused sandbox asks its owner and shows it waking right away")
  func wakingAsksTheOwner() async throws {
    let controller = makeController()
    controller.markFailed(for: studioB.id, message: "offline")
    await controller.loadSandboxMachineProfiles()

    try await controller.wakeSandbox(forMachineId: studioB.id)

    #expect(ownerFake.wokenIds == ["b"])
    #expect(controller.sandboxPower(forMachineId: studioB.id)?.power == .waking)
  }

  @Test("A failed wake check keeps waiting and a confirmed pause restores the retry state")
  func refreshWake() async throws {
    let controller = makeController()
    await controller.loadSandboxMachineProfiles()
    try await controller.wakeSandbox(forMachineId: studioB.id)

    ownerFake.failing = true
    await controller.refreshSandboxWake(forMachineId: studioB.id)
    #expect(controller.sandboxPower(forMachineId: studioB.id)?.power == .waking)

    ownerFake.failing = false
    await controller.refreshSandboxWake(forMachineId: studioB.id)
    #expect(controller.sandboxPower(forMachineId: studioB.id)?.power == .paused)
    #expect(ownerFake.wokenIds == ["b"])
  }

  @Test("A sandbox coming back from the archive names the workspace it restores until it is archived again")
  func restoringWorkspaces() {
    let workspaceId = UUID()
    func sandbox(state: String, deviceId: String? = nil, restores: Bool? = true) -> ServerSandbox {
      ServerSandbox(
        id: "s", vendor: "apple-container", name: "Box", state: state, deviceId: deviceId,
        workspaceId: workspaceId.uuidString.lowercased(), restoresWorkspace: restores)
    }

    #expect(
      RestoringWorkspace.byWorkspace([sandbox(state: "creating")]) == [
        workspaceId: .init(sandboxId: "s", vendorId: "apple-container", sandboxMachineId: nil)
      ])
    #expect(
      RestoringWorkspace.byWorkspace([sandbox(state: "ready", deviceId: "d1")])
        == [workspaceId: .init(sandboxId: "s", vendorId: "apple-container", sandboxMachineId: "cloud:d1")])
    #expect(RestoringWorkspace.byWorkspace([sandbox(state: "archived")]).isEmpty)
    #expect(RestoringWorkspace.byWorkspace([sandbox(state: "ready", restores: nil)]).isEmpty)
  }

  @Test("A restoring sandbox shows the same setup steps a new sandbox chat shows, then connects")
  func restoreProgress() {
    let progress = SandboxRestoreProgress()
    let tracker = progress.begin(
      RestoringWorkspace(sandboxId: "s", vendorId: "apple-container", sandboxMachineId: nil),
      clonedProjectName: "widget")
    func sandbox(state: String, steps: [ServerSandboxSetupStep]) -> ServerSandbox {
      ServerSandbox(
        id: "s", vendor: "apple-container", name: "Box", state: state, plan: ["create", "clone"], steps: steps)
    }
    let created = ServerSandboxSetupStep(
      stage: "create", startedAt: "2026-11-17T10:00:00.000Z", endedAt: "2026-11-17T10:00:05.000Z")
    let cloning = ServerSandboxSetupStep(stage: "clone", startedAt: "2026-11-17T10:00:05.000Z")
    let cloned = ServerSandboxSetupStep(
      stage: "clone", startedAt: "2026-11-17T10:00:05.000Z", endedAt: "2026-11-17T10:00:09.000Z")

    SandboxRestoreProgress.show(sandbox(state: "creating", steps: [created, cloning]), in: tracker)
    let running = SandboxStartSummary(steps: progress.phases)?.log
    SandboxRestoreProgress.show(sandbox(state: "ready", steps: [created, cloned]), in: tracker)

    #expect(running == "==> Creating sandbox\n==> Cloning widget")
    #expect(SandboxStartSummary(steps: progress.phases)?.log.hasSuffix("==> Connecting to sandbox") == true)
    #expect(SandboxStartSummary(steps: progress.phases)?.state == .running)
  }

  @Test("A refresh that can't reach the owning Mac keeps the profiles already known")
  func failedRefreshKeepsProfiles() async {
    let controller = makeController()
    await controller.loadSandboxMachineProfiles()

    ownerFake.failing = true
    await controller.loadSandboxMachineProfiles()

    #expect(controller.sandboxProfile(forMachineId: studioA.id)?.name == "Studio VM")
  }

  @Test("Checking and updating a lightweight sandbox through Cloud targets the same device")
  func cloudRunnerUpdates() async throws {
    let controller = MachineController(
      store: InMemoryStore(), projectList: ProjectListModel.fixture(), clientFactory: { [ownerFake] _ in ownerFake })
    let provider = signIn(controller, machines: [studioA])
    provider.cloudMachines[0].ephemeral = CloudEphemeralOrigin(
      provider: "daytona", ownerDeviceId: CloudSandboxClient.ownerDeviceId)
    let installed = "0.1.5-alpha.1"
    let latest = "0.1.5-alpha.2"
    provider.sandboxClient = CloudSandboxClient { method, path, body in
      switch path {
      case "/api/sandbox-profiles":
        return (Data(#"{"profiles":[]}"#.utf8), 200)
      case "/api/sandboxes":
        return (
          Data(
            #"[{"id":"one","provider":"daytona","name":"One","state":"ready","deviceId":"studio-a","runner":{"projectId":"p"}}]"#
              .utf8), 200
        )
      case "/api/sandboxes/one/update", "/api/sandboxes/one/update/apply":
        #expect(method == "POST")
        let request = try JSONDecoder().decode([String: String].self, from: body ?? Data())
        #expect(request == ["deviceId": "studio-a", "channel": "alpha"])
        if path.hasSuffix("/apply") {
          return (Data(#"{"accepted":true,"targetVersion":"\#(latest)","draining":true}"#.utf8), 200)
        }
        let status =
          #"{"currentVersion":"\#(installed)","latestVersion":"\#(latest)","updateAvailable":true,"channel":"alpha","migrationState":"ready"}"#
        return (Data(status.utf8), 200)
      default:
        return (Data(), 404)
      }
    }
    controller.serverUpdateChannel = .alpha
    await controller.loadSandboxMachineProfiles()
    await controller.refreshStatus(for: studioA.id)
    await controller.refreshServerUpdates(force: true)
    let center = UpdateCenter(machines: controller, appUpdate: AppUpdateModel(currentVersion: "1"))
    let group = try #require(center.sandboxGroups.first)
    #expect(group.updateAvailable)
    #expect(group.machineIds == [studioA.id])
    let update = controller.serverUpdate(for: studioA.id, client: ownerFake)
    let applied = try await update.start(.alpha)
    #expect(applied.accepted && applied.draining == true)
    #expect(applied.targetVersion == latest)
  }

  private func markingSandbox(_ machine: CloudMachine) -> CloudMachine {
    guard machine.deviceId != "owner" else { return machine }
    var marked = machine
    marked.ephemeral = CloudEphemeralOrigin(provider: "tart", ownerDeviceId: "owner")
    return marked
  }
}

private final class SandboxOwnerFakeServerClient: CodevisorServerClienting, @unchecked Sendable {
  let sandboxes: [ServerSandbox]
  let profiles: [ServerSandboxProfile]
  let providers: [ServerSandboxProvider]
  var failing = false
  var wokenIds: [String] = []

  init(sandboxes: [ServerSandbox], profiles: [ServerSandboxProfile], providers: [ServerSandboxProvider] = []) {
    self.sandboxes = sandboxes
    self.profiles = profiles
    self.providers = providers
  }

  func sandboxProviders() async throws -> [ServerSandboxProvider] { providers }

  func sandboxes() async throws -> [ServerSandbox] {
    if failing { throw CodevisorServerClientError.invalidResponse }
    return sandboxes
  }

  func sandboxProfiles() async throws -> [ServerSandboxProfile] {
    if failing { throw CodevisorServerClientError.invalidResponse }
    return profiles
  }

  func wakeSandbox(id: String) async throws -> ServerSandbox {
    wokenIds.append(id)
    guard let sandbox = sandboxes.first(where: { $0.id == id }) else {
      throw CodevisorServerClientError.invalidResponse
    }
    return sandbox
  }

  func info() async throws -> ServerInfo {
    ServerInfo(id: "owner", name: "Owner", kind: "local", version: "0.1.0", platform: "darwin", bindHost: "0.0.0.0")
  }
  func health() async throws -> ServerHealth {
    ServerHealth(ok: true, version: "0.1.0", database: "ready", bootId: nil)
  }
  func updateInfo(refresh: Bool, channel: ServerUpdateChannel) async throws -> ServerUpdateInfo {
    ServerUpdateInfo(
      currentVersion: "0.1.0", latestVersion: "0.1.0", updateAvailable: false,
      channel: "stable", checkedAt: nil, migrationState: "idle")
  }
  func listProjects() async throws -> [ServerProject] { [] }
  func listSessions() async throws -> [ServerSession] { [] }
  func latestShellEventCursor() async throws -> Int { 0 }
  func eventStream(since: Int) -> AsyncThrowingStream<ServerEventEnvelope, any Error> {
    AsyncThrowingStream { _ in }
  }
  func capabilities(cwd: String) async throws -> ServerCapabilities { ServerCapabilities(harnesses: []) }
  func listHarnesses() async throws -> [ServerHarness] { [] }
  func upsertProject(_ project: Project) async throws -> ServerProject { fatalError("unused") }
  func deleteProject(id: UUID) async throws {}
  func upsertSession(_ session: ChatSession) async throws -> ServerSession { fatalError("unused") }
  func updateSession(_ session: ChatSession) async throws -> ServerSession { fatalError("unused") }
  func deleteSession(id: UUID) async throws {}
  func promptSession(id: UUID, text: String) async throws -> ServerPromptAccepted { fatalError("unused") }
  func cancelSession(id: UUID) async throws {}
  func setSessionMode(id: UUID, modeId: String) async throws {}
  func setSessionConfig(id: UUID, configId: String, value: String) async throws {}
}
