import Foundation
import Observation
import Testing
import CodevisorTestSupport
@testable import CodevisorCore

@MainActor
@Suite("MachineController cloud machines")
struct MachineControllerCloudTests {
  @Test("allMachines appends synthesized entries for cloud-only machines")
  func allMachinesSynthesis() throws {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]

    let all = controller.allMachines
    #expect(all.map(\.id) == ["local", "cloud:dev-1"])
    let cloud = try #require(all.last)
    #expect(cloud.kind == "cloud")
    #expect(cloud.isCloud)
    #expect(cloud.name == "Cloud Mac")
    #expect(cloud.baseURL == CodevisorMachine.cloudPlaceholderBaseURL)
    #expect(controller.machine(for: "cloud:dev-1") == cloud)
  }

  @Test("Cloud entries exist only while signed in")
  func signedOutHidesCloudMachines() {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]
    #expect(controller.allMachines.count == 2)

    provider.isCloudSignedIn = false
    #expect(controller.allMachines.map(\.id) == ["local"])
    #expect(controller.machine(for: "cloud:dev-1") == nil)
  }

  private func makeRegisteredLocal(
    deviceId: String
  ) -> (
    controller: MachineController,
    projectList: ProjectListModel,
    provider: FakeCloudProvider,
    localTransport: FakeRelayRequestTransport
  ) {
    let localTransport = FakeRelayRequestTransport()
    localTransport.responsesByPath["/v1/info"] = """
      {"id":"local","name":"Local","kind":"local","version":"1.0.0",
       "platform":"darwin","bindHost":"127.0.0.1","cloudDeviceId":"\(deviceId)"}
      """
    let provider = FakeCloudProvider()
    let factory: MachineController.ClientFactory = { machine in
      guard machine.isLocal else { return provider.relayClient(for: machine) }
      return CodevisorServerClient(
        config: CodevisorServerConfig(
          baseURL: machine.baseURL,
          requestTransport: localTransport,
          webSocketTransport: UnusedWebSocketTransport()
        ))
    }
    let (controller, projectList, _) = makeController(provider: provider, clientFactory: factory)
    return (controller, projectList, provider, localTransport)
  }

  @Test("Entries named like this Mac are hidden only until its device ID is known")
  func dedup() async throws {
    let deviceId = "dev-this-mac"
    let (controller, _, provider, _) = makeRegisteredLocal(deviceId: deviceId)
    provider.cloudMachines = [
      makeCloudMachine(deviceId: deviceId, name: "This Mac (Cloud)"),
      makeCloudMachine(deviceId: "dev-name-clash", name: CodevisorMachine.local.name),
      makeCloudMachine(deviceId: "dev-name-clash-off", name: CodevisorMachine.local.name, online: false),
      makeCloudMachine(deviceId: "dev-only", name: "Only In Cloud"),
    ]

    #expect(controller.allMachines.map(\.id) == ["local", "cloud:\(deviceId)", "cloud:dev-only"])

    await controller.refreshStatus(for: "local")
    #expect(controller.statusByMachineId["local"]?.cloudDeviceId == deviceId)
    #expect(
      controller.allMachines.map(\.id) == [
        "local", "cloud:dev-name-clash", "cloud:dev-name-clash-off", "cloud:dev-only",
      ])
  }

  @Test("This Mac keeps its edited name and icon, even while its server is unreachable")
  func localMachineAdoptsCloudEdits() async throws {
    let deviceId = "dev-edited-mac"
    let (controller, _, provider, localTransport) = makeRegisteredLocal(deviceId: deviceId)
    var registration = makeCloudMachine(deviceId: deviceId, name: "Studio Desk")
    registration.icon = "macstudio"
    provider.cloudMachines = [registration]
    #expect(controller.machines.first?.name == CodevisorMachine.local.name)

    await controller.refreshStatus(for: "local")

    #expect(controller.machines.first?.name == "Studio Desk")
    #expect(controller.machines.first?.icon.systemImage == "macstudio")
    #expect(controller.allMachines.map(\.id) == ["local"])

    localTransport.responsesByPath["/v1/info"] = nil
    await controller.refreshStatus(for: "local")

    #expect(controller.statusByMachineId["local"]?.isReachable == false)
    #expect(controller.machines.first?.name == "Studio Desk")
    #expect(controller.allMachines.map(\.id) == ["local"])
  }

  @Test("This Mac shows its server's icon until the cloud has one, and keeps it while unreachable")
  func localMachineUsesServerIcon() async throws {
    let deviceId = "dev-laptop"
    let (controller, _, provider, localTransport) = makeRegisteredLocal(deviceId: deviceId)
    localTransport.responsesByPath["/v1/info"] = """
      {"id":"local","name":"Local","kind":"local","version":"1.0.0","platform":"darwin",
       "bindHost":"127.0.0.1","cloudDeviceId":"\(deviceId)","icon":"laptopcomputer"}
      """
    #expect(controller.machines.first?.icon == MachineIcon.fallback)

    await controller.refreshStatus(for: "local")
    #expect(controller.machines.first?.icon.systemImage == "laptopcomputer")

    var registration = makeCloudMachine(deviceId: deviceId, name: "Laptop")
    registration.icon = "house"
    provider.cloudMachines = [registration]
    #expect(controller.machines.first?.icon.systemImage == "house")

    registration.icon = "macbook.gen2"
    provider.cloudMachines = [registration]
    #expect(controller.machines.first?.icon.systemImage == "laptopcomputer")

    provider.cloudMachines = []
    localTransport.responsesByPath["/v1/info"] = nil
    await controller.refreshStatus(for: "local")
    #expect(controller.machines.first?.icon.systemImage == "laptopcomputer")
  }

  @Test("A cloud machine without a chosen icon shows the icon its server reports")
  func cloudMachineUsesServerIcon() async throws {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine(deviceId: "dev-rack", name: "Rack")]
    #expect(controller.machine(for: "cloud:dev-rack")?.icon == MachineIcon.fallback)

    controller.connection(for: "cloud:dev-rack").reportedIcon = "server.rack"
    #expect(controller.machine(for: "cloud:dev-rack")?.icon.systemImage == "server.rack")
    #expect(controller.icon(for: provider.cloudMachines[0]).systemImage == "server.rack")
  }

  @Test("This Mac's probe prunes records under its cloud twin id")
  func probePrunesCloudTwinRecords() async throws {
    let deviceId = "dev-twin"
    let (controller, projectList, provider, _) = makeRegisteredLocal(deviceId: deviceId)
    provider.cloudMachines = [makeCloudMachine(deviceId: deviceId, name: "This Mac (Cloud)")]

    let twinId = "cloud:\(deviceId)"
    await projectList.installProjectWithChat(machineId: twinId, folder: "/srv/studio-work", title: "twin chat")
    #expect(projectList.projects.contains { $0.serverId == twinId })

    await controller.refreshStatus(for: "local")

    #expect(!projectList.projects.contains { $0.serverId == twinId })
    #expect(!projectList.sessions.contains { $0.serverId == twinId })
    #expect(controller.canonicalComposerMachineId(for: twinId) == "local")
  }

  @Test("A remembered composer machine resolves to a live machine, or to nothing once it is gone")
  func composerMachineIdResolution() {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine(deviceId: "dev-rack", name: "Rack")]

    #expect(controller.canonicalComposerMachineId(for: "local") == "local")
    #expect(controller.canonicalComposerMachineId(for: "cloud:dev-rack") == "cloud:dev-rack")
    #expect(controller.canonicalComposerMachineId(for: "cloud:dev-retired") == nil)
    #expect(controller.canonicalComposerMachineId(for: "ssh-retired-box") == nil)
  }

  @Test("A workspace's machine is its own, or removed once a verified roster drops it, never another machine")
  func workspaceMachineResolution() {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine(deviceId: "dev-rack", name: "Rack")]

    guard case let .listed(listed) = controller.workspaceMachine(for: "cloud:dev-rack") else {
      Issue.record("the listed machine wasn't found")
      return
    }
    #expect(listed.name == "Rack")
    #expect(controller.workspaceMachine(for: "cloud:dev-retired") == .removed)
    #expect(controller.workspaceMachine(for: "ssh-retired-box") == .unknown)

    provider.isCloudRosterVerified = false
    #expect(controller.workspaceMachine(for: "cloud:dev-retired") == .unknown)
    provider.isCloudRosterVerified = true
    provider.isCloudSignedIn = false
    #expect(controller.workspaceMachine(for: "cloud:dev-retired") == .unknown)
  }

  @Test("A resolved local registration removes its cloud twin before fleet sync")
  func resolvedLocalRegistrationPrunesTwin() async {
    let deviceId = "local-device"
    let twinId = "cloud:\(deviceId)"
    let (controller, projectList, provider) = makeController()
    provider.cloudMachines = [
      makeCloudMachine(deviceId: deviceId, name: "Local Through Cloud")
    ]
    await projectList.installProjectWithChat(machineId: twinId, folder: "/srv/local-work", title: "duplicate")
    #expect(projectList.sessions.contains { $0.serverId == twinId })

    controller.adoptLocalCloudIdentity(deviceId: deviceId)

    #expect(controller.statusByMachineId["local"]?.cloudDeviceId == deviceId)
    #expect(controller.allMachines.map(\.id) == ["local"])
    #expect(!projectList.projects.contains { $0.serverId == twinId })
    #expect(!projectList.sessions.contains { $0.serverId == twinId })
  }

}

extension MachineControllerCloudTests {
  @Test("An in-flight cloud twin snapshot cannot resurrect pruned records")
  func inFlightTwinSnapshotCannotResurrectRecords() async throws {
    let deviceId = "dev-racing-twin"
    let twinId = "cloud:\(deviceId)"
    let projectId = UUID()
    let sessionId = UUID()
    let local = SyncFakeServerClient(projects: [], sessions: [])
    local.configureInfoId("local")
    local.configureInfoCloudDeviceId(deviceId)
    let provider = FakeCloudProvider()
    let (controller, projectList, _) = makeController(
      provider: provider,
      clientFactory: { machine in machine.isLocal ? local : provider.relayClient(for: machine) })
    provider.cloudMachines = [makeCloudMachine(deviceId: deviceId, name: "Local (Cloud)")]
    provider.requestTransport.responsesByPath["/v1/info"] = """
      {"id":"local","name":"Local","kind":"local","version":"0.1.0",
       "platform":"darwin","bindHost":"127.0.0.1","cloudDeviceId":"\(deviceId)"}
      """
    provider.requestTransport.responsesByPath["/v1/events/cursor"] = #"{"cursor":0}"#
    provider.requestTransport.responsesByPath["/v1/projects"] = """
      [{"id":"\(projectId.uuidString)","name":"racing-twin",
        "origin":"codevisor","createdAt":"2026-06-30T00:00:00.000Z",
        "locations":[{"id":"loc-1","projectId":"\(projectId.uuidString)",
          "serverId":"local","folderPath":"/srv/racing-twin",
          "createdAt":"2026-06-30T00:00:00.000Z","isGitRepository":false}]}]
      """
    provider.requestTransport.responsesByPath["/v1/sessions"] = """
      [{"id":"\(sessionId.uuidString)","projectId":"\(projectId.uuidString)",
        "serverId":"local","harnessId":"codex","agentSessionId":null,
        "title":"racing twin chat","origin":"codevisor",
        "createdAt":"2026-06-30T00:00:01.000Z",
        "updatedAt":"2026-06-30T00:00:02.000Z","usage":null}]
      """
    provider.requestTransport.responsesByPath["/v1/navigation"] = """
      {"eventCursor":0,"projects":\(provider.requestTransport.responsesByPath["/v1/projects"]!),
      "sessions":\(provider.requestTransport.responsesByPath["/v1/sessions"]!),"workspaces":[],"panes":[]}
      """
    let sessionsGate = TestSignal()
    provider.requestTransport.gatesByPath["/v1/navigation"] = sessionsGate

    var connectedMachineIds: [String] = []
    controller.onMachineConnected = { connectedMachineIds.append($0) }

    let connect = Task { await controller.prepareMachine(twinId) }
    await awaitObserved { provider.requestTransport.requestCount(for: "/v1/navigation") == 1 }
    #expect(provider.requestTransport.requestCount(for: "/v1/navigation") == 1)

    await controller.refreshStatus(for: "local")
    sessionsGate.signal()
    await connect.value

    #expect(!projectList.projects.contains { $0.serverId == twinId })
    #expect(!projectList.sessions.contains { $0.serverId == twinId })
    #expect(controller.statusByMachineId[twinId] == nil)
    #expect(!connectedMachineIds.contains(twinId))
    #expect(controller.allMachines.map(\.id) == ["local"])
  }

}

extension MachineControllerCloudTests {
  @Test("Dead cloud identities' records are pruned after a roster refresh")
  func deadCloudRecordPrune() async throws {
    let (controller, projectList, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine(deviceId: "dev-1")]
    let liveId = "cloud:dev-1"
    let deadId = "cloud:dev-gone"
    for serverId in [liveId, deadId] {
      await projectList.installProjectWithChat(machineId: serverId, folder: "/srv/\(serverId)")
    }
    #expect(projectList.sessions.contains { $0.serverId == deadId })

    controller.pruneDeadCloudRecords()

    #expect(!projectList.projects.contains { $0.serverId == deadId })
    #expect(!projectList.sessions.contains { $0.serverId == deadId })
    #expect(projectList.projects.contains { $0.serverId == liveId })
    #expect(projectList.sessions.contains { $0.serverId == liveId })

    provider.isCloudRosterVerified = false
    provider.cloudMachines = []
    controller.pruneDeadCloudRecords()
    #expect(projectList.projects.contains { $0.serverId == liveId })
    provider.isCloudRosterVerified = true

    provider.isCloudSignedIn = false
    controller.pruneDeadCloudRecords()
    #expect(projectList.projects.contains { $0.serverId == liveId })
  }

  @Test("A machine that was connected when it left the account is pruned on the next roster refresh, not at relaunch")
  func connectedMachineLeavesRoster() async throws {
    let (controller, projectList, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]
    provider.requestTransport.responsesByPath["/v1/info"] = """
      {"id":"m1","name":"Sandbox","kind":"remote","version":"2.0.0",
       "platform":"linux","bindHost":"127.0.0.1","cloudDeviceId":"dev-1"}
      """
    await controller.refreshStatus(for: "cloud:dev-1")
    await projectList.installProjectWithChat(machineId: "cloud:dev-1", folder: "/srv/sandbox")

    provider.cloudMachines = []
    controller.pruneDeadCloudRecords()

    #expect(projectList.sessions.isEmpty)
    #expect(controller.statusByMachineId["cloud:dev-1"] == nil)
  }

  @Test("A cloud machine yields a relay-backed client and status")
  func cloudRelayClient() async throws {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]
    provider.requestTransport.responsesByPath["/v1/info"] = """
      {"id":"m1","name":"Cloud Mac","kind":"remote","version":"2.0.0",
       "platform":"darwin","bindHost":"127.0.0.1","cloudDeviceId":"dev-1"}
      """

    let info = try await controller.client(for: "cloud:dev-1").info()
    #expect(info.name == "Cloud Mac")
    #expect(provider.configRequests.contains("dev-1"))
    #expect(provider.requestTransport.paths.contains("/v1/info"))

    await controller.refreshStatus(for: "cloud:dev-1")
    #expect(controller.statusByMachineId["cloud:dev-1"]?.isReachable == true)
    #expect(controller.statusByMachineId["cloud:dev-1"]?.cloudDeviceId == "dev-1")
  }

  @Test("A cloud id with no relay yields a failing client, never the local machine's")
  func unresolvedCloudIdNeverFallsBackToLocal() async {
    let (controller, _, provider) = makeController()
    provider.isCloudSignedIn = false
    let client = controller.client(for: "cloud:dev-1")
    await #expect(throws: MachineUnreachableError.self) {
      _ = try await client.capabilities(cwd: "/tmp")
    }

    provider.isCloudSignedIn = true
    provider.cloudMachines = [makeCloudMachine()]
    provider.requestTransport.responsesByPath["/v1/info"] = """
      {"id":"m1","name":"Cloud Mac","kind":"remote","version":"2.0.0",
       "platform":"darwin","bindHost":"127.0.0.1","cloudDeviceId":"dev-1"}
      """
    let reachable = controller.client(for: "cloud:dev-1")
    let info = try? await reachable.info()
    #expect(info?.name == "Cloud Mac")
  }

  @Test("serverConfig(for:) is relay-backed for cloud ids, plain otherwise")
  func serverConfigRouting() {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]

    let cloudConfig = controller.serverConfig(for: "cloud:dev-1")
    #expect(cloudConfig.requestTransport != nil)
    #expect(cloudConfig.webSocketTransport != nil)
    #expect(cloudConfig.baseURL == CodevisorMachine.cloudPlaceholderBaseURL)

    let localConfig = controller.serverConfig(for: "local")
    #expect(localConfig.requestTransport == nil)
    #expect(localConfig.baseURL == CodevisorMachine.local.baseURL)
  }

  @Test("A listening loopback bridge replaces the placeholder baseURL")
  func loopbackBaseURLSynthesis() throws {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]

    #expect(
      controller.machine(for: "cloud:dev-1")?.baseURL
        == CodevisorMachine.cloudPlaceholderBaseURL
    )

    let loopback = URL(string: "http://127.0.0.1:54321")!
    provider.loopbackURLsByDeviceId["dev-1"] = loopback
    #expect(controller.machine(for: "cloud:dev-1")?.baseURL == loopback)
    #expect(controller.serverConfig(for: "cloud:dev-1").baseURL == loopback)
    #expect(controller.serverConfig(for: "cloud:dev-1").requestTransport != nil)
  }

  @Test("Sign-out with a cloud machine selected falls back to local")
  func signOutFallsBackToLocal() {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]
    controller.registry.selectedMachineId = "cloud:dev-1"

    provider.isCloudSignedIn = false
    controller.handleCloudAccountSignedOut()
    #expect(controller.selectedMachineId == "local")
    #expect(controller.selectedMachine == .local)
  }

  @Test("A cloud machine arriving on a client-only platform is auto-selected")
  func autoSelectsCloudMachine() async throws {
    let store = InMemoryStore()
    let (controller, _, provider) = makeController(store: store, localServer: nil)
    provider.requestTransport.responsesByPath["/v1/info"] = """
      {"id":"m1","name":"Dev Remote","kind":"remote","version":"2.0.0",
       "platform":"darwin","bindHost":"127.0.0.1","cloudDeviceId":"dev-1"}
      """
    #expect(controller.selectedMachineId == "local")

    provider.cloudMachines = [makeCloudMachine()]
    controller.reconcileCloudSelection()

    #expect(controller.selectedMachine.isCloud)
    #expect(controller.selectedMachineId == "cloud:dev-1")
    await controller.prepareMachine(controller.selectedMachineId)
    #expect(provider.configRequests.contains("dev-1"))
    #expect(provider.requestTransport.paths.contains("/v1/info"))

    let persisted = try JSONDecoder().decode(
      MachineRegistry.self,
      from: #require(store.loadData(forKey: "machines"))
    )
    #expect(persisted.selectedMachineId == "cloud:dev-1")
  }

  @Test("A working local server remains the default when cloud machines arrive")
  func localServerRemainsDefault() {
    let (controller, _, provider) = makeController(
      localServer: StubLocalServer()
    )

    provider.cloudMachines = [makeCloudMachine()]
    controller.reconcileCloudSelection()

    #expect(controller.selectedMachineId == "local")
  }

  @Test("Auto-selection prefers an online machine over list order")
  func autoSelectPrefersOnlineMachine() {
    let (controller, _, provider) = makeController(localServer: nil)
    provider.cloudMachines = [
      makeCloudMachine(deviceId: "dev-offline", name: "Offline Mac", online: false),
      makeCloudMachine(deviceId: "dev-online", name: "Online Mac", online: true),
    ]
    controller.reconcileCloudSelection()

    #expect(controller.selectedMachineId == "cloud:dev-online")
  }

  @Test("Auto-selection falls back to list order when no machine is online")
  func autoSelectFallsBackToListOrderWhenAllOffline() {
    let (controller, _, provider) = makeController(localServer: nil)
    provider.cloudMachines = [
      makeCloudMachine(deviceId: "dev-a", name: "A Mac", online: false),
      makeCloudMachine(deviceId: "dev-b", name: "B Mac", online: false),
    ]
    controller.reconcileCloudSelection()

    #expect(controller.selectedMachineId == "cloud:dev-a")
  }

  @Test("With no machines at all, a client-only platform stays on the placeholder")
  func autoSelectStaysLocalWithNoOtherMachines() {
    let (controller, _, _) = makeController(localServer: nil)
    controller.reconcileCloudSelection()

    #expect(controller.selectedMachineId == "local")
  }

  @Test("A persisted cloud selection resolves to local until the account arrives")
  func persistedCloudSelectionFallsBackWhileSignedOut() throws {
    let store = InMemoryStore()
    try store.saveData(
      JSONEncoder().encode(MachineRegistry(selectedMachineId: "cloud:dev-1")),
      forKey: "machines"
    )

    let projectList = ProjectListModel.fixture()
    let controller = MachineController(store: store, projectList: projectList)
    #expect(controller.selectedMachineId == "cloud:dev-1")
    #expect(controller.selectedMachine == .local)

    let provider = FakeCloudProvider()
    provider.cloudMachines = [makeCloudMachine()]
    controller.cloudProvider = provider
    controller.reconcileCloudSelection()
    #expect(controller.selectedMachine.isCloud)
  }

  @Test("effectiveHTTPBaseURL waits for a cloud machine's loopback bridge")
  func effectiveBaseURLCloudMachineWaitsForBridge() async {
    let (controller, _, provider) = makeController()
    let cloud = makeCloudMachine()
    provider.cloudMachines = [cloud]

    let clock = AdvancingServerUpdateScheduler()
    clock.onSleep = {
      provider.loopbackURLsByDeviceId[cloud.deviceId] = URL(string: "http://127.0.0.1:50505")!
    }
    let url = await controller.effectiveHTTPBaseURL(forMachineId: "cloud:dev-1", scheduler: clock.scheduler)
    #expect(url == URL(string: "http://127.0.0.1:50505"))
  }

  @Test("effectiveHTTPBaseURL gives up when the bridge never comes up")
  func effectiveBaseURLCloudMachineTimesOut() async {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = [makeCloudMachine()]

    let clock = AdvancingServerUpdateScheduler()
    let url = await controller.effectiveHTTPBaseURL(
      forMachineId: "cloud:dev-1", scheduler: clock.scheduler
    )
    #expect(clock.elapsed == .seconds(10))
    #expect(url == nil)
  }
}

@MainActor
@Observable
final class StubLocalServer: LocalServerControlling {
  var state: LocalCodevisorServerState = .idle
  var dataUpgradeProgress: LocalDataUpgradeProgress?
  var onUpdateRequested: (@MainActor () -> Void)?

  func configureManagedService(_ service: LocalCodevisorManagedService) {}
  func ensureRunning() async -> LocalCodevisorServerState { state }
  func prepareForAppUpdate(onStatus: @escaping @MainActor (String) -> Void) async -> Bool { true }
  func abandonAppUpdate() async {}
  func shutdown() async -> Bool { true }
}
