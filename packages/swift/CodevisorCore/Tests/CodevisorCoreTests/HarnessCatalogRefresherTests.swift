import ACPKit
import CodevisorTestSupport
import ConcurrencyExtras
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("HarnessCatalogRefresher", .timeLimit(.minutes(1)))
struct HarnessCatalogRefresherTests {
  private static let machine = CodevisorMachine.local.id

  @Test("Signing in refreshes the machine's models without a composer open")
  func signInRefreshesModels() async {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [Self.codex, Self.claude]) }
    let environment = makeEnvironment(fake)
    environment.configCache.store([Self.codex], forServer: Self.machine)

    environment.machines.onHarnessAuthChanged?(Self.machine)

    await awaitObserved { !environment.configCache.options(forHarness: "claude-code", onServer: Self.machine).isEmpty }
    #expect(
      environment.configCache.capabilities(forServer: Self.machine).map(\.harness.id) == ["codex", "claude-code"])
  }

  @Test("A harness whose model check failed is retried within seconds until it reports models")
  func retriesFailedModelCheck() async throws {
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    let checks = LockIsolated(0)
    fake.capabilitiesHandler = { _ in
      let check = checks.withValue { count in
        count += 1
        return count
      }
      return ServerCapabilities(harnesses: [check < 3 ? Self.claudeCheckFailed : Self.claude])
    }
    let clock = TestClock()
    let cache = ConfigOptionCache(store: InMemoryStore(), clock: clock)
    cache.store([Self.claude], forServer: Self.machine)

    _ = try await cache.revalidateMachineCapabilities(forServer: Self.machine, client: fake)
    await clock.waitForSleep(.seconds(2))
    #expect(cache.options(forHarness: "claude-code", onServer: Self.machine) == Self.claude.configOptions)
    #expect(cache.needsCapabilityRevalidation(forServer: Self.machine))

    clock.advance(by: .seconds(2))
    await clock.waitForSleep(.seconds(4))
    clock.advance(by: .seconds(4))

    await awaitObserved { cache.capabilities(forServer: Self.machine) == [Self.claude] }
    #expect(checks.value == 3)
    #expect(!cache.needsCapabilityRevalidation(forServer: Self.machine))
  }

  @Test("A failed forced fetch clears freshness and retries on the next open after backoff runs out")
  func retriesTransportFailure() async throws {
    let clock = TestClock()
    let cache = ConfigOptionCache(store: InMemoryStore(), clock: clock)
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    let checks = LockIsolated(0)
    fake.capabilitiesHandler = { _ in
      let check = checks.withValue { count in
        count += 1
        return count
      }
      switch check {
      case 1: return ServerCapabilities(harnesses: [Self.claude])
      case 2...6: throw URLError(.networkConnectionLost)
      case 7: return ServerCapabilities(harnesses: [Self.claudeCheckFailed])
      default: return ServerCapabilities(harnesses: [Self.claude, Self.codex])
      }
    }

    _ = try await cache.revalidateMachineCapabilities(forServer: Self.machine, client: fake)
    await #expect(throws: URLError.self) {
      _ = try await cache.revalidateCapabilities(forServer: Self.machine, cwd: "", client: fake, force: true)
    }
    #expect(cache.needsCapabilityRevalidation(forServer: Self.machine))
    #expect(cache.capabilities(forServer: Self.machine) == [Self.claude])

    for seconds in [2, 4, 8, 16, 30] {
      await clock.waitForSleep(.seconds(seconds))
      clock.advance(by: .seconds(seconds))
    }
    await awaitObserved { cache.capabilities(forServer: Self.machine).first?.inspectionFailed == true }
    #expect(cache.needsCapabilityRevalidation(forServer: Self.machine))

    let catalog = try await cache.revalidateMachineCapabilities(forServer: Self.machine, client: fake)
    #expect(catalog == [Self.claude, Self.codex])
    #expect(!cache.needsCapabilityRevalidation(forServer: Self.machine))
  }

  @Test("An account change cancels a pending model retry")
  func cancelsOnInvalidation() async throws {
    let clock = TestClock()
    let cache = ConfigOptionCache(store: InMemoryStore(), clock: clock)
    let fake = SyncFakeServerClient(projects: [], sessions: [])
    fake.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [Self.claudeCheckFailed]) }
    _ = try await cache.revalidateMachineCapabilities(forServer: Self.machine, client: fake)
    await clock.waitForSleep(.seconds(2))

    cache.invalidateCapabilities(forServer: Self.machine)
    await clock.changed.cancellableWait { clock.pendingCount == 0 }
    fake.capabilitiesHandler = { _ in ServerCapabilities(harnesses: [Self.codex]) }
    let models = try await cache.revalidateMachineCapabilities(forServer: Self.machine, client: fake)
    #expect(models == [Self.codex])
  }

  private func makeEnvironment(_ fake: SyncFakeServerClient) -> AppEnvironment {
    AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()),
      settings: AppSettingsModel(store: InMemoryStore()),
      machineStore: InMemoryStore(),
      harnessService: PreviewHarnessService(),
      machineClientFactory: { _ in fake }
    )
  }

  nonisolated private static let codex = capability(id: "codex", name: "Codex", model: "gpt-5")
  nonisolated private static let claude = capability(id: "claude-code", name: "Claude Code", model: "opus")
  nonisolated private static let claudeCheckFailed = ServerHarnessCapability(
    harness: harness(id: "claude-code", name: "Claude Code"), configOptions: [], inspectionFailed: true)

  nonisolated private static func capability(id: String, name: String, model: String) -> ServerHarnessCapability {
    ServerHarnessCapability(
      harness: harness(id: id, name: name),
      configOptions: [
        SessionConfigOption(
          id: "model", name: "Model", category: SessionConfigOption.Category.model, currentValue: model,
          options: [SessionConfigSelectOption(value: model, name: model)])
      ]
    )
  }

  nonisolated private static func harness(id: String, name: String) -> ServerHarness {
    ServerHarness(
      id: id, name: name, symbolName: "sparkle", source: "registry", launchKind: "executable",
      enabled: true, readiness: ServerHarnessReadiness(state: "ready", detail: nil))
  }
}
