import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

extension MachineControllerUpdateTests {
  private func makeController(
    fake: SyncFakeServerClient, attempts: Int, clock: AdvancingServerUpdateScheduler
  ) -> MachineController {
    MachineController(
      store: InMemoryStore(),
      projectList: ProjectListModel.fixture(),
      clientFactory: { _ in fake },
      updatePollInterval: .milliseconds(2),
      updatePollAttempts: attempts,
      updateScheduler: clock.scheduler
    )
  }

  @Test("A fresh controller follows an existing update without applying it again")
  func resumeRemoteUpdate() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(current: "1.0", latest: "2.0")
    fake.configureDrain(polls: 5)
    _ = try await fake.applyServerUpdate(channel: .stable)
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 5, clock: clock)
    let remote = accountMachine("remote-a", name: "Remote")
    signIn(controller, machines: [remote])
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: remote.id)
    await controller.refreshServerUpdates(for: [remote.id], force: false)
    await controller.connectionsById[remote.id]?.serverUpdate.observer?.value
    #expect(fake.appliedUpdates == 1)
    #expect(controller.serverUpdateInfo(for: remote.id)?.currentVersion == "2.0")
    #expect(controller.serverUpdatePhase(for: remote.id) == .idle)
  }

  @Test("Closing the caller and retrying leaves a single observer for a long install")
  func updatesOutliveCaller() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(current: "1.0", latest: "2.0")
    fake.applyProgressReports = Array(
      repeating: ServerUpdateApplyState(state: "installing", targetVersion: "2.0", at: "attempt"),
      count: 6)
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 3, clock: clock)
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")
    let first = Task { await controller.updateServer(machineId: "local") }
    let second = Task { await controller.updateServer(machineId: "local") }
    first.cancel()
    await second.value
    #expect(controller.serverUpdateInfo(for: "local")?.currentVersion == "2.0")
    await first.value
    #expect(fake.appliedUpdates == 1)
    #expect(controller.serverUpdatePhase(for: "local") == .idle)
  }

  @Test("Convergence follows the build the machine reports installing")
  func remoteServerUpdateConvergesOnReportedBuild() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(
      current: "0.1.102",
      latest: "0.1.102-alpha.661",
      installedVersion: "0.1.102",
      currentBuildNumber: 659,
      targetBuildNumber: 661,
      installedBuildNumber: 660
    )
    fake.applyProgressReports = [
      ServerUpdateApplyState(
        state: "installing", message: "Installing…", targetVersion: "0.1.102-alpha.660",
        targetBuildNumber: 660, at: "2026-06-30T00:00:03.000Z")
    ]
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 50, clock: clock)
    controller.serverUpdateChannel = .alpha
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")

    await controller.updateServer(machineId: "local")

    #expect(fake.appliedUpdates == 1)
    #expect(controller.serverUpdatePhase(for: "local") == .idle)
    #expect(controller.connectionsById["local"]?.availability == .ready)
    #expect(controller.statusByMachineId["local"]?.isReachable == true)
  }

  @Test("A restart that lands as the wait ends still converges")
  func remoteServerUpdateLateRestartConverges() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(current: "0.1.0", latest: "0.2.0")
    fake.configureRestartDowntime(polls: 3)
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 3, clock: clock)
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")

    await controller.updateServer(machineId: "local")

    #expect(controller.serverUpdatePhase(for: "local") == .idle)
    #expect(controller.serverUpdateInfo(for: "local")?.updateAvailable == false)
    #expect(controller.connectionsById["local"]?.availability == .ready)
  }

  @Test("A machine back on an older build than requested stays usable and says so")
  func remoteServerUpdateShortOfTargetIsNotLatched() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(
      current: "0.1.102",
      latest: "0.1.102-alpha.661",
      installedVersion: "0.1.102",
      currentBuildNumber: 659,
      targetBuildNumber: 661,
      installedBuildNumber: 660
    )
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 6, clock: clock)
    controller.serverUpdateChannel = .alpha
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")

    await controller.updateServer(machineId: "local")

    guard case let .failed(message) = controller.serverUpdatePhase(for: "local") else {
      Issue.record("Expected a failed phase, got \(controller.serverUpdatePhase(for: "local"))")
      return
    }
    #expect(
      message
        == "The server restarted into 0.1.102-alpha.660, but 0.1.102-alpha.661 is still available. Try updating again.")
    #expect(controller.connectionsById["local"]?.availability == .ready)
    #expect(controller.serverUpdateInfo(for: "local")?.updateAvailable == true)
    #expect(controller.serverUpdateInfo(for: "local")?.currentBuildNumber == 660)
  }

  @Test("A reachable machine that never restarted is reported as such")
  func remoteServerUpdateNeverRestarted() {
    let before = ServerHealth(ok: true, version: "0.1.0", database: "ready", bootId: "a", buildNumber: 10)
    #expect(
      ServerUpdateRun.notConvergedMessage(initial: before, current: before, refreshed: nil)
        == "The server is still running the previous version and never restarted. Check it on the machine directly.")
    let rebooted = ServerHealth(ok: true, version: "0.1.1", database: "ready", bootId: "b", buildNumber: 10)
    #expect(
      ServerUpdateRun.notConvergedMessage(initial: before, current: rebooted, refreshed: nil)
        == "The server restarted into 0.1.1, but a newer release is still available. Try updating again.")
  }

  @Test("Requests keep flowing while the machine pauses chats, and wait only once it restarts")
  func remoteServerUpdateHoldsRequestsOnlyForTheRestart() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(current: "0.1.0", latest: "0.2.0")
    fake.configureDrain(polls: 3)
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 50, clock: clock)
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")
    var seen: [ServerAvailability] = []
    clock.onSleep = { [weak controller] in
      guard let availability = controller?.availability(for: "local"), seen.last != availability else { return }
      seen.append(availability)
    }

    await controller.updateServer(machineId: "local")

    #expect(seen == [.ready, .waiting(.updating)])
    #expect(controller.serverUpdatePhase(for: "local") == .idle)
    #expect(controller.availability(for: "local") == .ready)
  }

  @Test("A machine that never restarts gets its paused chats back and stays usable")
  func remoteServerUpdateNeverRestartingReleasesChats() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(current: "0.1.0", latest: "0.2.0")
    fake.configureNeverRestarts()
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 3, clock: clock)
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")
    var held = false
    clock.onSleep = { [weak controller] in
      if controller?.availability(for: "local") != .ready { held = true }
    }

    await controller.updateServer(machineId: "local")

    #expect(
      controller.serverUpdatePhase(for: "local")
        == .failed(
          "The server is still running the previous version and never restarted. Check it on the machine directly."))
    #expect(fake.operationLog.last == "restart.drain.cancel")
    #expect(!held)
    #expect(controller.availability(for: "local") == .ready)
  }

  @Test("A failure the machine reports gives its paused chats back")
  func remoteServerUpdateReportedFailureReleasesChats() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(current: "0.1.0", latest: "0.2.0")
    fake.configureApplyFailure(message: "Codevisor isn't open on this Mac, so it couldn't install the update.")
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 50, clock: clock)
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")

    await controller.updateServer(machineId: "local")

    #expect(
      controller.serverUpdatePhase(for: "local")
        == .failed("Codevisor isn't open on this Mac, so it couldn't install the update."))
    #expect(fake.operationLog == ["restart.drain.cancel"])
    #expect(controller.availability(for: "local") == .ready)
  }

  @Test("A harness run the machine refuses never stops its Codevisor update")
  func remoteServerUpdateSurvivesRefusedHarnessRun() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.configureUpdate(current: "0.1.0", latest: "0.2.0")
    fake.configureUpdateRunRefusal(
      CodevisorServerClientError.httpStatus(409, #"{"error":"An operation is already running for codex"}"#))
    let clock = AdvancingServerUpdateScheduler()
    let controller = makeController(fake: fake, attempts: 50, clock: clock)
    defer { controller.stopEventSync() }
    await controller.refreshStatus(for: "local")

    await controller.updateServer(machineId: "local", harnessIds: ["codex"])

    #expect(fake.appliedUpdates == 1)
    #expect(controller.serverUpdatePhase(for: "local") == .idle)
    #expect(controller.serverUpdateInfo(for: "local")?.updateAvailable == false)
  }
}
