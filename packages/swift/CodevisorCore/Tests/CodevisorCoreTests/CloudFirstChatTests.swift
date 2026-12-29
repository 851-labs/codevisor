import CodevisorClient
import CodevisorCloud
import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("First chat from a signed-in account with no computers", .timeLimit(.minutes(1)))
struct CloudFirstChatTests {
  @Test(
    "Consent and a selected Cloud key let a fresh chat claim its workspace and send once", arguments: [false, true])
  func firstChat(withRepository: Bool) async throws {
    let fixture = FirstChatFixture()
    let controller = fixture.controller
    defer { controller.model?.shutdown() }
    controller.composerText = "first prompt"
    #expect(fixture.machines.allMachines.isEmpty)
    #expect(!controller.canSend)
    try await fixture.configureCloud()
    let target = try #require(controller.initialSandboxTarget)
    controller.sandboxTarget = target
    #expect(!controller.canSend)

    let client = try #require(fixture.cloud.sandboxClient)
    try await fixture.machines.sandboxSignIns.save(" sample-key ", for: .codex, using: client)
    if withRepository {
      fixture.navigation.store.useCloudProjects([fixture.repository])
      let group = try #require(fixture.navigation.projectList.fleetActiveProjectGroups.first)
      try #require(controller.stageSandboxProject(group))
    }
    try #require(controller.canSend)
    #expect(controller.sandboxPrewarm == nil)
    await controller.send()
    await awaitObserved { controller.hasSentFirst && controller.sends.unsent.isEmpty }

    let created = try #require(fixture.creations.first)
    #expect(fixture.creations.count == 1)
    #expect(created.profileId == "profile-daytona")
    #expect(created.projectId == fixture.draft?.projectId)
    #expect(created.projectId != Project.runTargetPlaceholder(serverId: "local").id)
    #expect(created.projectName == (withRepository ? fixture.repository.name : nil))
    #expect(created.repoUrl == (withRepository ? fixture.repository.repoUrl : nil))
    #expect(created.harnessId == "codex")
    #expect(created.defersWorkspace)
    let workspace = try #require(fixture.claimedWorkspace)
    #expect(fixture.navigation.workspaces.workspace(id: workspace)?.serverId == "cloud:vm")
    #expect(controller.serverSession?.serverId == "cloud:vm")
    #expect(controller.serverSession?.id == fixture.draft?.id)
    #expect(fixture.machines.chatMachines.isEmpty)
    #expect(!fixture.navigation.projectList.projects.contains { $0.awaitsScratchFolder })
    let session = try #require(fixture.draft)
    #expect(fixture.cloud.requestTransport.requestCount(for: "/v1/sessions/\(session.id.uuidString)/prompt") == 1)
  }
}

@MainActor
private final class FirstChatFixture {
  struct Creation: Decodable {
    let id: String
    let profileId: String
    let projectId: UUID
    let projectName: String?
    let repoUrl: String?
    let defersWorkspace: Bool
    let harnessId: String
  }

  let navigation = NavigationFixture()
  let cloud = FakeCloudProvider()
  let machines: MachineController
  let controller: SessionController
  let repository = CloudAccountProject(
    id: UUID().uuidString, name: "Hello", repoUrl: "https://github.com/example/hello",
    repoKey: "github.com/example/hello", machineId: CloudSandboxClient.ownerDeviceId)
  var draft: ChatSession?
  var creations: [Creation] = []
  var claimedWorkspace: UUID?
  private let remoteId = UUID().uuidString
  private var agreed = false
  private var configured = false

  init() {
    machines = MachineController(store: InMemoryStore(), projectList: navigation.projectList)
    machines.cloudProvider = cloud
    controller = SessionController(
      project: .runTargetPlaceholder(serverId: "local"), configCache: ConfigOptionCache(store: InMemoryStore()),
      composerDefaults: ComposerDefaultsStore(store: InMemoryStore()), serverClient: nil, machines: machines)
    cloud.sandboxClient = CloudSandboxClient { [weak self] method, path, data in
      guard let self else { throw CancellationError() }
      let result = try await self.reply(method, path, data ?? Data())
      return (Data(result.utf8), 200)
    }
    controller.onFirstSend = { [weak self] _ in self?.startDraft() }
    controller.onSandboxReady = { [navigation] previous, relocated, project in
      SandboxSessionRelocation.relocate(
        previous, to: relocated, project: project, projectList: navigation.projectList,
        workspaces: navigation.workspaces)
    }
  }

  func configureCloud() async throws {
    let client = try #require(cloud.sandboxClient)
    let settings = SandboxSettingsModel()
    await settings.loadConsent(from: client)
    try #require(settings.needsEnabling)
    await settings.enable(using: client)
    try #require(settings.consent?.agreed == true)
    await machines.sandboxSignIns.refresh(using: client)
    #expect(machines.sandboxSignIns.selected.isEmpty)
    await machines.sandboxProfiles.load(
      composerId: "local", from: RoutedSandboxClient(cloud: client, machine: nil)
    ) { _ in .unreachable }
  }

  private func startDraft() {
    let session = navigation.projectList.newSession(
      in: controller.project, harnessId: controller.selectedHarnessId, syncToServer: false)
    draft = session
    controller.serverSession = session
    controller.hostWorkspaceId =
      navigation.workspaces.ensureWorkspace(
        for: WorkspaceSessionSeed(
          sessionId: session.id, initialName: "First chat", serverId: session.serverId, projectId: session.projectId,
          rootDirectory: nil, worktreeName: nil, assignedWorkspaceId: nil), legacyGroups: nil
      ).id
  }

  private func reply(_ method: String, _ path: String, _ body: Data) throws -> String {
    switch (method, path) {
    case ("GET", "/api/sandbox-consent"):
      return #"{"statementVersion":4,"agreed":false}"#
    case ("PUT", "/api/sandbox-consent"):
      agreed = try JSONDecoder().decode([String: Int].self, from: body) == ["statementVersion": 4]
      return #"{"statementVersion":4,"agreed":\#(agreed)}"#
    case ("GET", "/api/sandbox-environment") where agreed:
      return
        #"{"signIns":[{"id":"old","harnessId":"claude-code","label":"Old","selected":false}],"plugins":[],"gitHosts":[]}"#
    case ("PUT", "/api/sandbox-environment/sign-ins/codex") where agreed:
      configured = try JSONDecoder().decode([String: String].self, from: body) == ["apiKey": "sample-key"]
      return #"{"id":"key","harnessId":"codex","label":"Codex"}"#
    case ("POST", "/api/sandboxes") where configured:
      creations.append(try JSONDecoder().decode(Creation.self, from: body))
      return try sandbox()
    case ("GET", "/api/sandboxes"):
      return try "[" + sandbox() + "]"
    case ("POST", _) where path == "/api/sandboxes/\(creations.first?.id ?? "")/workspace":
      claimedWorkspace = try JSONDecoder().decode([String: UUID].self, from: body)["workspaceId"]
      try connectSandbox()
      return try sandbox()
    default:
      return CloudSandboxSendTests.answer(method, path)
    }
  }

  private func sandbox() throws -> String {
    let creation = try #require(creations.first)
    return """
      {"id":"\(creation.id)","provider":"daytona","name":"box","state":"ready","deviceId":"vm",
       "remoteProjectId":"\(remoteId)","createdOn":"codevisor-cloud"}
      """
  }

  private func connectSandbox() throws {
    let session = try #require(draft)
    let id = session.id.uuidString
    let date = "2026-12-01T00:00:00.000Z"
    cloud.requestTransport.responsesByPath = [
      "/v1/projects": """
      [{"id":"\(remoteId)","name":"project","origin":"codevisor","createdAt":"\(date)",
      "locations":[{"id":"loc","projectId":"\(remoteId)","serverId":"vm","folderPath":"/workspace","createdAt":"\(date)"}]}]
      """,
      "/v1/capabilities": """
      {"harnesses":[{"harness":{"id":"codex","name":"Codex","symbolName":"cpu","source":"registry",
       "launchKind":"executable","enabled":true,"readiness":{"state":"ready"},
       "auth":{"state":"authenticated","accounts":[],"loginMethods":[],"supportsMultipleAccounts":false}},
       "configOptions":[]}]}
      """,
      "/v1/sessions/\(id)/open": """
      {"session":{"id":"\(id)","projectId":"\(remoteId)","serverId":"vm","harnessId":"codex",
        "title":"First chat","origin":"codevisor","createdAt":"\(date)"},
       "transcript":{"items":[],"setupActivities":[],"stateUpdates":[],"hasNewer":false,"hasMore":false,"eventCursor":0}}
      """,
      "/v1/sessions/\(id)/prompt": #"{"accepted":true,"sessionId":"\#(id)"}"#,
    ]
    var machine = makeCloudMachine(deviceId: "vm")
    machine.ephemeral = CloudEphemeralOrigin(provider: "daytona", ownerDeviceId: CloudSandboxClient.ownerDeviceId)
    cloud.cloudMachines = [machine]
    machines.markReady(for: "cloud:vm")
  }
}
