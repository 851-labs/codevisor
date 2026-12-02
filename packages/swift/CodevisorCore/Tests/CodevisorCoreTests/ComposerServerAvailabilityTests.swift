import ACPKit
import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Composer server availability")
struct ComposerServerAvailabilityTests {
  @Test(
    "A goal for a machine that can't take it keeps its draft and isn't submitted",
    arguments: Obstacle.allCases)
  func blockedGoalKeepsItsDraft(obstacle: Obstacle) async {
    let fixture = Fixture()
    let controller = fixture.controller
    fixture.block(with: obstacle)
    controller.composerText = "Continue my work"
    var accepted = false
    controller.onFirstSend = { _ in accepted = true }

    controller.isGoalComposerArmed = true
    await controller.submitGoalFromComposer()

    #expect(!accepted)
    #expect(controller.composerText == "Continue my work")
    #expect(controller.isGoalComposerArmed)
    #expect(!controller.hasAcceptedFirstSend)
  }

  @Test(
    "A No project message for a machine that can't take it opens its chat at once and is Not Delivered after 30 seconds",
    .timeLimit(.minutes(1)), arguments: Obstacle.allCases)
  func blockedMessageOpensItsChat(obstacle: Obstacle) async throws {
    let clock = TestClock()
    let fixture = Fixture(sendClock: clock)
    let controller = fixture.controller
    fixture.block(with: obstacle)
    controller.composerText = "Continue my work"
    var accepted = false
    controller.onFirstSend = { _ in accepted = true }

    try #require(controller.canSend)
    await controller.send()
    await awaitObserved { controller.hasAcceptedFirstSend }
    let message = try #require(controller.pendingUserMessage)

    #expect(accepted)
    #expect(message.text == "Continue my work")
    #expect(controller.composerText.isEmpty)
    #expect(controller.project.awaitsScratchFolder)

    await clock.waitForSleep(UnreachableSend.limit)
    clock.advance(by: UnreachableSend.limit)
    await awaitObserved {
      controller.transcriptProjectionInput.deliveries[message.id] == .failed(reason: UnreachableSend.reason)
    }
    #expect(controller.hasTranscriptToShow)
    fixture.unblock()
  }

  @Test("Switching to a ready machine readies the same draft while the old machine stays offline")
  func switchToReadyMachine() async {
    let fixture = Fixture()
    fixture.machines.markFailed(for: "macbook", message: "Offline")
    fixture.machines.markReady(for: "studio")
    fixture.controller.composerText = "Use the Studio"

    await fixture.controller.retarget(
      to: .runTargetPlaceholder(serverId: "studio"),
      serverClient: fixture.client
    )

    #expect(fixture.controller.isServerReady)
    #expect(fixture.controller.composerText == "Use the Studio")
    #expect(fixture.controller.project.serverId == "studio")
    fixture.machines.beginWaiting(for: "macbook", reason: .connecting)
    #expect(fixture.controller.isServerReady)
    fixture.machines.beginWaiting(for: "studio", reason: .connecting)
    #expect(!fixture.controller.isServerReady)
    fixture.machines.markReady(for: "studio")
    #expect(fixture.controller.isServerReady)
  }

  @Test("A cached target is unavailable until its connection has been prepared")
  func unknownAvailabilityDoesNotPermitSend() {
    let fixture = Fixture()
    fixture.controller.composerText = "Wait for discovery"
    #expect(fixture.controller.selectedHarness != nil)
    #expect(!fixture.controller.isServerReady)
    #expect(fixture.controller.serverAvailability == .waiting(.connecting))
  }

  @Test("A route change on the original machine cannot redirect a retargeted draft")
  func routeChangeUsesCurrentTarget() async {
    let fixture = Fixture()
    fixture.machines.markReady(for: "studio")
    await fixture.controller.retarget(
      to: .runTargetPlaceholder(serverId: "studio"), serverClient: fixture.client
    )
    let replacement = SyncFakeServerClient(projects: [], sessions: [])

    fixture.controller.adoptServerClient(replacement, forServer: "macbook")
    #expect(fixture.controller.serverClient as? SyncFakeServerClient === fixture.client)
    fixture.controller.adoptServerClient(replacement, forServer: "studio")
    #expect(fixture.controller.serverClient as? SyncFakeServerClient === replacement)
  }

  @Test(
    "A late response from the old machine cannot replace the chosen machine's capabilities",
    arguments: [false, true])
  func pendingPreparationDoesNotBlockSwitch(oldRequestFails: Bool) async {
    let fixture = Fixture()
    let gate = FetchGate()
    let oldClient = SyncFakeServerClient(projects: [], sessions: [])
    let oldCapability = Self.capability(id: "old-harness")
    oldClient.capabilitiesHandler = { _ in
      await gate.wait()
      if oldRequestFails { throw CodevisorServerClientError.invalidResponse }
      return ServerCapabilities(harnesses: [oldCapability])
    }
    fixture.machines.markReady(for: "macbook")
    fixture.machines.markReady(for: "studio")
    let controller = SessionController(
      project: .runTargetPlaceholder(serverId: "macbook"),
      configCache: ConfigOptionCache(store: InMemoryStore()),
      serverClient: oldClient,
      machines: fixture.machines
    )
    controller.composerText = "Keep this draft"
    let preparation = Task { await controller.prepare() }
    await gate.awaitWaiter()
    fixture.machines.markFailed(for: "macbook", message: "Disconnected")

    await controller.retarget(
      to: .runTargetPlaceholder(serverId: "studio"), serverClient: fixture.client
    )
    #expect(controller.isServerReady)
    #expect(controller.selectedHarnessId == "codex")
    await gate.release()
    await preparation.value

    #expect(controller.project.serverId == "studio")
    #expect(controller.selectedHarnessId == "codex")
    #expect(controller.composerText == "Keep this draft")
    #expect(controller.isServerReady)
  }

  @Test("An offline draft can prepare when its own machine recovers")
  func prepareAfterRecovery() async {
    let fixture = Fixture()
    fixture.controller.harnesses = []
    fixture.controller.selectedHarnessId = nil
    fixture.controller.composerText = "Resume when connected"
    fixture.client.capabilitiesHandler = { _ in
      Issue.record("An unavailable machine must not be queried")
      return ServerCapabilities(harnesses: [])
    }
    await fixture.controller.prepare()
    #expect(fixture.controller.selectedHarnessId == nil)

    let capability = Self.capability()
    fixture.client.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [capability]) }
    fixture.machines.markReady(for: "macbook")
    await fixture.controller.prepare()

    #expect(fixture.controller.selectedHarnessId == "codex")
    #expect(fixture.controller.composerText == "Resume when connected")
  }

  private static func capability(id: String = "codex") -> ServerHarnessCapability {
    ServerHarnessCapability(
      harness: ServerHarness(
        id: id, name: id, symbolName: "sparkle", source: "registry",
        launchKind: "executable", enabled: true,
        readiness: ServerHarnessReadiness(state: "ready")
      ),
      configOptions: []
    )
  }

  enum Obstacle: CaseIterable, Sendable {
    case connecting
    case offline
    case restarting
    case pausedForUpdate
  }

  @MainActor
  private struct Fixture {
    let client: SyncFakeServerClient
    let machines: MachineController
    let controller: SessionController

    func block(with obstacle: Obstacle) {
      switch obstacle {
      case .connecting: machines.connection(for: "macbook").availability = .waiting(.connecting)
      case .offline: machines.connection(for: "macbook").availability = .failed("Offline")
      case .restarting: machines.connection(for: "macbook").availability = .waiting(.restarting)
      case .pausedForUpdate:
        machines.markReady(for: "macbook")
        machines.connection(for: "macbook").restartDrain = ServerRestartDrainState(
          state: "drained", remaining: 0, pausedSessionIds: [])
      }
    }

    func unblock() {
      machines.connection(for: "macbook").restartDrain = nil
      machines.markReady(for: "macbook")
    }

    init(sendClock: any Clock<Duration> = ContinuousClock()) {
      client = SyncFakeServerClient(projects: [], sessions: [])
      let capability = ComposerServerAvailabilityTests.capability()
      client.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [capability]) }
      let store = InMemoryStore()
      machines = MachineController(
        store: store,
        projectList: ProjectListModel.fixture(),
        clientFactory: { [client] _ in client }
      )
      controller = SessionController(
        project: .runTargetPlaceholder(serverId: "macbook"),
        configCache: ConfigOptionCache(store: InMemoryStore()),
        serverClient: client,
        machines: machines,
        sendClock: sendClock
      )
      controller.harnesses = [capability.harness]
      controller.selectedHarnessId = capability.harness.id
    }
  }
}
