import ACPKit
import CodevisorClient
import CodevisorCloud
import Foundation
import Testing

@testable import CodevisorCore

private actor CloudRequests {
  struct Creation: Decodable {
    let harnessId: String?
  }

  private(set) var creation: Creation?

  func record(_ method: String, _ path: String, _ data: Data?) throws {
    if method == "POST", path == "/api/sandboxes", let data {
      creation = try JSONDecoder().decode(Creation.self, from: data)
    }
  }
}

@MainActor
@Suite("Starting a chat in a cloud sandbox with no Mac online")
struct CloudSandboxSendTests {
  static let daytona = SandboxTarget(
    profileId: "profile-daytona", profileName: "Daytona sandbox", vendorId: "daytona", machineNoun: "Daytona sandbox")

  @Test("A cloud sandbox is created by Codevisor Cloud, and the chat can be sent while the project's Mac is offline")
  func cloudCreatesWithoutTheMac() async throws {
    let requests = CloudRequests()
    let cloud = FakeCloudProvider()
    cloud.sandboxClient = CloudSandboxClient { method, path, data in
      try await requests.record(method, path, data)
      return (Data(Self.answer(method, path).utf8), 200)
    }
    let machines = MachineController(store: InMemoryStore(), projectList: ProjectListModel.fixture())
    machines.cloudProvider = cloud
    let controller = SessionController(
      project: Project.fromFolder(URL(fileURLWithPath: "/tmp/hello-world"), serverId: "local"),
      configCache: ConfigOptionCache(store: InMemoryStore()),
      composerDefaults: ComposerDefaultsStore(store: InMemoryStore()),
      serverClient: nil,
      machines: machines
    )

    await machines.sandboxProfiles.load(
      composerId: "local", from: RoutedSandboxClient(cloud: cloud.sandboxClient, machine: nil)
    ) { _ in .unreachable }
    controller.selectedHarnessId = "opencode"
    controller.sandboxTarget = Self.daytona
    let prewarm = try #require(controller.sandboxPrewarm)
    try await prewarm.created()

    #expect(!controller.isServerReady)
    #expect(controller.sandboxRunsInCloud)
    #expect(controller.sendReadiness == .ready)
    #expect(await requests.creation?.harnessId == "opencode")
    #expect(machines.sandboxProfiles.choices(for: "local").map(\.id) == ["profile-daytona"])
  }

  nonisolated static func answer(_ method: String, _ path: String) -> String {
    switch (method, path) {
    case ("GET", "/api/sandbox-providers"): #"{"providers":[],"capabilities":[]}"#
    case ("GET", "/api/sandbox-accounts"): #"{"accounts":[]}"#
    case ("GET", "/api/sandbox-profiles"):
      #"{"profiles":[{"id":"profile-daytona","name":"Daytona sandbox","provider":"daytona","values":{},"createdAt":"2026-12-01T00:00:00.000Z"}]}"#
    case ("GET", "/api/sandbox-profiles/availability"): #"{"profiles":[]}"#
    default: #"{"id":"box","provider":"daytona","name":"box","state":"creating"}"#
    }
  }

  @Test(
    "A chat that lands on its sandbox runs on the chosen model, else the remembered one, else the agent's default there"
  )
  func sandboxChatAlwaysHasAModel() {
    let offered = SessionConfigOption(
      id: "model", name: "Model", category: SessionConfigOption.Category.model, currentValue: "gpt-5.5",
      options: ["gpt-5.5", "gpt-5.5-mini"].map { SessionConfigSelectOption(value: $0, name: $0) })

    #expect(SessionController.sandboxModel(chosen: "gpt-5.5-mini", remembered: nil, offered: offered) == "gpt-5.5-mini")
    #expect(SessionController.sandboxModel(chosen: nil, remembered: "gpt-5.5-mini", offered: offered) == "gpt-5.5-mini")
    #expect(
      SessionController.sandboxModel(chosen: "retired", remembered: "also-retired", offered: offered) == "gpt-5.5")
    #expect(SessionController.sandboxModel(chosen: nil, remembered: nil, offered: offered) == "gpt-5.5")
  }

  @Test("A chat that had no agent to carry takes one you're signed in to on the sandbox, not just the first ready one")
  func sandboxChatTakesASignedInAgent() throws {
    let glm = try Self.harness("glm", auth: nil)
    let codex = try Self.harness("codex", auth: "authenticated")
    let claude = try Self.harness("claude", auth: "checking")

    #expect(SessionController.sandboxAgent(among: [glm, codex], signInsSettled: false) == "codex")
    #expect(SessionController.sandboxAgent(among: [glm, claude], signInsSettled: false) == nil)
    #expect(SessionController.sandboxAgent(among: [glm, claude], signInsSettled: true) == "glm")
  }

  private static func harness(_ id: String, auth: String?) throws -> ServerHarness {
    let authJSON = auth.map {
      #","auth":{"state":"\#($0)","accounts":[],"loginMethods":[],"supportsMultipleAccounts":false}"#
    }
    let json =
      #"{"id":"\#(id)","name":"\#(id)","symbolName":"cpu","source":"registry","launchKind":"executable","enabled":true,"readiness":{"state":"ready"}\#(authJSON ?? "")}"#
    return try JSONDecoder().decode(ServerHarness.self, from: Data(json.utf8))
  }

  @Test("A Mac's own VM is still made by that Mac")
  func localStaysOnTheMac() {
    let target = SandboxTarget(profileId: "tart", profileName: "macOS VM", vendorId: "tart", machineNoun: "Tart VM")
    #expect(!target.runsInCloud)
    #expect(Self.daytona.runsInCloud)
  }
}
