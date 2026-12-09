import CodevisorClient
import CodevisorCloud
import Foundation
import Testing

@testable import CodevisorCore

private actor CloudRequests {
  var paths: [String] = []
  func record(_ method: String, _ path: String) { paths.append("\(method) \(path)") }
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
    cloud.sandboxClient = CloudSandboxClient { method, path, _ in
      await requests.record(method, path)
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
    controller.sandboxTarget = Self.daytona
    let prewarm = try #require(controller.sandboxPrewarm)
    try await prewarm.created()

    #expect(!controller.isServerReady)
    #expect(controller.sandboxRunsInCloud)
    #expect(controller.sendReadiness == .ready)
    #expect(await requests.paths.contains("POST /api/sandboxes"))
    #expect(machines.sandboxProfiles.choices(for: "local").map(\.id) == ["profile-daytona"])
  }

  private nonisolated static func answer(_ method: String, _ path: String) -> String {
    switch (method, path) {
    case ("GET", "/api/sandbox-providers"): #"{"providers":[],"capabilities":[]}"#
    case ("GET", "/api/sandbox-accounts"): #"{"accounts":[]}"#
    case ("GET", "/api/sandbox-profiles"):
      #"{"profiles":[{"id":"profile-daytona","name":"Daytona sandbox","provider":"daytona","values":{},"createdAt":"2026-12-01T00:00:00.000Z"}]}"#
    case ("GET", "/api/sandbox-profiles/availability"): #"{"profiles":[]}"#
    default: #"{"id":"box","provider":"daytona","name":"box","state":"creating"}"#
    }
  }

  @Test("A Mac's own VM is still made by that Mac")
  func localStaysOnTheMac() {
    let target = SandboxTarget(profileId: "tart", profileName: "macOS VM", vendorId: "tart", machineNoun: "Tart VM")
    #expect(!target.runsInCloud)
    #expect(Self.daytona.runsInCloud)
  }
}
