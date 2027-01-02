import Foundation
import Testing
@testable import CodevisorCore
@testable import CodevisorCoreMac

@MainActor
extension LocalCodevisorServerTests {
  @Test("Only fresh forward checkpoints from the current boot extend startup")
  func validatesStartupCheckpoints() throws {
    let directory = try makeTemporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let status = directory.appendingPathComponent("server-startup.json")
    let server = LocalCodevisorServer(
      client: FakeLocalServerClient(healthResults: []),
      databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"), startupStatusURL: status
    )
    server.startupAttemptStartedAt = Date().addingTimeInterval(-1)
    var progress = LocalServerStartupProgress(stage: "loadingRuntime", completed: 2, bootId: "new", pid: 123)
    func write() throws { try JSONEncoder().encode(progress).write(to: status, options: .atomic) }
    try write()
    #expect(server.refreshStartupProgress(expectedBootId: nil))
    #expect(!server.refreshStartupProgress(expectedBootId: "new"))
    progress.bootId = "other"
    try write()
    #expect(!server.refreshStartupProgress(expectedBootId: "new"))
    progress.bootId = "new"
    progress.startedAt = "2020-01-01T00:00:00.000Z"
    try write()
    #expect(!server.refreshStartupProgress(expectedBootId: "new"))
    progress = LocalServerStartupProgress(stage: "openingDatabase", completed: 3, bootId: "new", pid: 123)
    try write()
    #expect(server.refreshStartupProgress(expectedBootId: "new"))
    progress.stage = "acquiringDatabase"
    try write()
    #expect(!server.refreshStartupProgress(expectedBootId: "new"))
    progress.stage = "openingDatabase"
    progress.completed = 7
    try write()
    #expect(!server.refreshStartupProgress(expectedBootId: "new"))
    #expect(server.startupProgress?.completed == 3)
    server.completeStartup()
    #expect(server.startupProgress?.fractionCompleted == 1)
  }

  @Test("An actual checkpoint extends the initial managed startup budget")
  func checkpointsExtendWait() async throws {
    let entrypoint = try makeRuntimeEntrypoint(version: "0.2.0")
    let directory = entrypoint.deletingLastPathComponent()
    defer { try? FileManager.default.removeItem(at: directory) }
    let status = directory.appendingPathComponent("server-startup.json")
    var health = ServerHealth.running(version: "0.2.0")
    health.serviceManaged = true
    health.bootId = "progress-boot"
    let client = FakeLocalServerClient(
      healthResults: Array(repeating: .failure(TestError()), count: 8) + [.success(health)])
    let server = LocalCodevisorServer(
      client: client, entrypoint: entrypoint, databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"), startupStatusURL: status,
      healthPollInterval: .milliseconds(1), healthPollAttempts: 20, managedStartupPollAttempts: 2
    )
    server.configureManagedService(
      LocalCodevisorManagedService(
        start: {
          let progress = LocalServerStartupProgress(
            stage: "loadingRuntime", completed: 2, bootId: "progress-boot", pid: 123)
          try JSONEncoder().encode(progress).write(to: status, options: .atomic)
        }, stop: {}, jobState: { .running(pid: 123) }))
    #expect(await server.ensureRunning() == .started)
    #expect(server.startupProgress?.completed == 7)
    #expect(client.healthCallCount == 9)
  }

  @Test("A stalled startup obeys elapsed time even with a live launchd process", arguments: [0, 25])
  func stalledStartupDeadline(probeDelayMilliseconds: Int) async throws {
    let directory = try makeTemporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let client = FakeLocalServerClient(healthResults: Array(repeating: .failure(TestError()), count: 100))
    let clock = AdvancingLocalServerScheduler()
    let server = LocalCodevisorServer(
      client: client, databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"), startupStallTimeout: .milliseconds(20),
      healthPollInterval: .milliseconds(2), healthPollAttempts: 100, processWork: { _ in nil }
    )
    var jobProbes = 0
    let state = await server.waitUntilHealthy(
      process: nil, expectedBootId: nil,
      jobProbe: {
        jobProbes += 1
        clock.advance(by: .milliseconds(probeDelayMilliseconds))
        return .running(pid: 123)
      }, scheduler: clock.scheduler)
    guard case let .unavailable(message) = state else { Issue.record("Expected timeout"); return }
    #expect(message.contains("stopped progressing"))
    #expect(jobProbes == 1)
    #expect(server.startupCanRetry)
    let polls = probeDelayMilliseconds == 0 ? 10 : 8
    #expect(client.healthCallCount == polls)
    #expect(clock.requestedIntervals == Array(repeating: .milliseconds(2), count: polls))
    #expect(clock.elapsed == .milliseconds(polls * 2 + probeDelayMilliseconds))
  }

  @Test("A server that says nothing yet is left alone while its process works")
  func silentWorkExtendsWait() async throws {
    let directory = try makeTemporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let client = FakeLocalServerClient(
      healthResults: Array(repeating: .failure(TestError()), count: 60) + [.success(.running(version: "0.2.0"))])
    let clock = AdvancingLocalServerScheduler()
    var diskBytes: UInt64 = 0
    let server = LocalCodevisorServer(
      client: client, databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"), startupStallTimeout: .milliseconds(40),
      healthPollInterval: .milliseconds(2), healthPollAttempts: 100,
      processWork: { pid in
        diskBytes += 5_000_000
        return ServerProcessWork(pid: pid, cpuTime: .seconds(1), diskBytes: diskBytes)
      }
    )

    let state = await server.waitUntilHealthy(
      process: nil, expectedBootId: nil, initialAttemptLimit: 20,
      jobProbe: { .running(pid: 123) }, scheduler: clock.scheduler)

    #expect(state == .started)
    #expect(client.healthCallCount == 61)
  }

  @Test("A process that waits for a lock, and neither reads nor computes, is stuck")
  func idleProcessIsStuck() async throws {
    let directory = try makeTemporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let clock = AdvancingLocalServerScheduler()
    var cpuTime: Duration = .seconds(2)
    let server = LocalCodevisorServer(
      client: FakeLocalServerClient(healthResults: Array(repeating: .failure(TestError()), count: 100)),
      databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"), startupStallTimeout: .milliseconds(40),
      healthPollInterval: .milliseconds(2), healthPollAttempts: 100,
      processWork: { pid in
        cpuTime += .milliseconds(5)
        return ServerProcessWork(pid: pid, cpuTime: cpuTime, diskBytes: 5_000_000)
      }
    )

    let state = await server.waitUntilHealthy(
      process: nil, expectedBootId: nil,
      jobProbe: { .running(pid: 123) }, scheduler: clock.scheduler)

    guard case let .unavailable(message) = state else { Issue.record("Expected a stall"); return }
    #expect(message.contains("stopped progressing"))
    #expect(clock.elapsed == .milliseconds(40))
  }

  @Test("Shutdown verifies ownership even when HTTP no longer answers")
  func shutdownWaitsForOwnership() async throws {
    let directory = try makeTemporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let client = FakeLocalServerClient(healthResults: [.failure(TestError())])
    let clock = AdvancingLocalServerScheduler()
    var checks = 0
    var signals = 0
    let server = LocalCodevisorServer(
      client: client, databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"),
      staleListenerTerminator: { _ in signals += 1 },
      shutdownProbe: {
        checks += 1; return checks >= 3
      }
    )
    server.startupScheduler = clock.scheduler
    #expect(await server.shutdown())
    #expect(checks == 3)
    #expect(signals == 1)
    #expect(client.healthCallCount == 0)
    #expect(client.shutdownRequests == 1)
    #expect(clock.elapsed == .milliseconds(800))
  }

  @Test("Shutdown stops waiting at its ownership deadline")
  func shutdownOwnershipDeadline() async throws {
    let directory = try makeTemporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let client = FakeLocalServerClient(healthResults: [])
    let clock = AdvancingLocalServerScheduler()
    var lastProbeAt: Duration?
    var signals = 0
    let server = LocalCodevisorServer(
      client: client, databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"),
      staleListenerTerminator: { _ in signals += 1 },
      shutdownProbe: {
        lastProbeAt = clock.elapsed
        return false
      }
    )
    server.startupScheduler = clock.scheduler

    #expect(await !server.shutdown())
    #expect(client.shutdownRequests == 1)
    #expect(signals == 1)
    #expect(lastProbeAt == .milliseconds(9_800))
    #expect(clock.elapsed == .seconds(10))
  }

  @Test("Update waits only for the server to pause its chats, then gives up at the deadline")
  func updatePauseDeadline() async throws {
    let directory = try makeTemporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let client = FakeLocalServerClient(healthResults: [])
    client.drainResult = ServerRestartDrainState(state: "draining", remaining: 1)
    let clock = AdvancingLocalServerScheduler()
    let server = LocalCodevisorServer(
      client: client,
      databasePath: directory.appendingPathComponent("db.sqlite").path,
      logURL: directory.appendingPathComponent("server.log"))
    var statuses: [String] = []
    #expect(
      await !server.drainForAppUpdate(
        onStatus: { statuses.append($0) }, pauseTimeout: .milliseconds(5),
        pollInterval: .milliseconds(1), scheduler: clock.scheduler))
    #expect(client.drainBegins == 1)
    #expect(clock.elapsed == .milliseconds(5))
    #expect(statuses.first == "Pausing 1 chat for the update…")
    client.drainResult = ServerRestartDrainState(state: "drained", remaining: 0)
    #expect(await server.drainForAppUpdate(onStatus: { _ in }, scheduler: clock.scheduler))
    #expect(clock.elapsed == .milliseconds(5))
  }

  @Test("A deadline returns even when its operation ignores cancellation")
  func requestDeadlineIgnoresLateResult() async throws {
    let clock = AdvancingLocalServerScheduler()
    var continuation: CheckedContinuation<Int, Never>?
    do {
      _ = try await StartupDeadline.run(for: .milliseconds(10), scheduler: clock.scheduler) {
        await withCheckedContinuation {
          continuation = $0
          clock.advance(by: .milliseconds(10))
        }
      }
      Issue.record("Expected request timeout")
    } catch { #expect(error is StartupDeadlineError) }
    #expect(clock.elapsed == .milliseconds(10))
    continuation?.resume(returning: 42)
    #expect(try await StartupDeadline.run(for: .seconds(1), scheduler: clock.scheduler) { 7 } == 7)
  }
}
