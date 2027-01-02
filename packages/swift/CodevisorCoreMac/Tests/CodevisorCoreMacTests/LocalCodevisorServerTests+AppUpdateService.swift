import Foundation
import Testing
@testable import CodevisorCore
@testable import CodevisorCoreMac

@MainActor
extension LocalCodevisorServerTests {
  @Test("An update pauses the chats before the service goes, and brings it back when it fails")
  func failedUpdateBringsServiceBack() async throws {
    let launchd = FakeLaunchd(entrypoint: try makeRuntimeEntrypoint(version: "0.2.0"))
    defer { launchd.remove() }
    let client = launchd.client(isAnsweringAfter: 2)
    let server = launchd.server(client: client)

    #expect(await server.prepareForAppUpdate())
    #expect(!launchd.isRegistered)
    #expect(launchd.pausesBeforeStop == [1])
    #expect(client.shutdownRequests == 0)

    await server.abandonAppUpdate()

    #expect(launchd.isRegistered)
    #expect(server.state == .started)
  }

  @Test("An update that is called off before the service goes leaves the server alone")
  func calledOffUpdateKeepsService() async throws {
    let launchd = FakeLaunchd(entrypoint: try makeRuntimeEntrypoint(version: "0.2.0"))
    defer { launchd.remove() }
    let client = launchd.client(isAnsweringAfter: 0)
    client.drainResult = ServerRestartDrainState(state: "draining", remaining: 1)
    let server = launchd.server(client: client)

    let drained = await server.drainForAppUpdate(
      onStatus: { _ in }, pauseTimeout: .milliseconds(1), scheduler: AdvancingLocalServerScheduler().scheduler)
    await server.abandonAppUpdate()

    #expect(!drained)
    #expect(launchd.isRegistered)
    #expect(launchd.pausesBeforeStop.isEmpty)
  }

  @Test("The next start brings the service back when the app ended right after taking it away")
  func nextStartBringsServiceBack() async throws {
    let launchd = FakeLaunchd(entrypoint: try makeRuntimeEntrypoint(version: "0.2.0"))
    defer { launchd.remove() }
    #expect(await launchd.server(client: launchd.client(isAnsweringAfter: 0)).prepareForAppUpdate())
    #expect(!launchd.isRegistered)

    let nextStart = launchd.server(client: launchd.client(isAnsweringAfter: 1))

    #expect(await nextStart.ensureRunning() == .started)
    #expect(launchd.isRegistered)
  }
}

@MainActor
private final class FakeLaunchd {
  private(set) var isRegistered = true
  private(set) var pausesBeforeStop: [Int] = []
  private let entrypoint: URL
  private var folder: URL { entrypoint.deletingLastPathComponent() }

  init(entrypoint: URL) {
    self.entrypoint = entrypoint
  }

  func remove() {
    try? FileManager.default.removeItem(at: folder)
  }

  func client(isAnsweringAfter failures: Int) -> FakeLocalServerClient {
    var health = ServerHealth.running(version: "0.2.0")
    health.serviceManaged = true
    return FakeLocalServerClient(
      healthResults: Array(repeating: .failure(TestError()), count: failures)
        + Array(repeating: .success(health), count: 20))
  }

  func server(client: FakeLocalServerClient) -> LocalCodevisorServer {
    let server = LocalCodevisorServer(
      client: client, entrypoint: entrypoint, databasePath: folder.appendingPathComponent("db.sqlite").path,
      logURL: folder.appendingPathComponent("server.log"), healthPollInterval: .milliseconds(1),
      shutdownProbe: { [self] in !isRegistered })
    server.configureManagedService(
      LocalCodevisorManagedService(
        start: { [self] in isRegistered = true },
        stop: { [self] in
          pausesBeforeStop.append(client.drainBegins)
          isRegistered = false
        },
        jobState: { [self] in isRegistered ? .running(pid: 123) : .stopped }))
    return server
  }
}
