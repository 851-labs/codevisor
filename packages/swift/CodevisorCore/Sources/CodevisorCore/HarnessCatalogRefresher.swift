import Foundation

@MainActor
final class HarnessCatalogRefresher {
  typealias Fetch = @Sendable (_ harnessId: String?) async throws -> [ServerHarnessCapability]

  private struct Target: Hashable {
    let serverId: String
    let cwd: String
  }

  private enum Retry {
    case catalog
    case harnesses([String])
  }

  private static let retryDelays: [Duration] = [.seconds(2), .seconds(4), .seconds(8), .seconds(16), .seconds(30)]
  private let clock: any Clock<Duration>
  private var requests: [Target: Task<[ServerHarnessCapability]?, any Error>] = [:]
  private var retries: [String: Task<Void, Never>] = [:]

  init(clock: any Clock<Duration>) {
    self.clock = clock
  }

  func invalidate(forServer serverId: String) {
    retries.removeValue(forKey: serverId)?.cancel()
    for target in requests.keys where target.serverId == serverId {
      requests.removeValue(forKey: target)?.cancel()
    }
  }

  func refresh(
    cache: ConfigOptionCache, serverId: String, cwd: String, force: Bool, fetch: @escaping Fetch
  ) async throws -> [ServerHarnessCapability]? {
    let target = Target(serverId: serverId, cwd: cwd)
    if let request = requests[target] { return try await request.value }
    if !force, retries[serverId] != nil, cache.hasCatalog(forServer: serverId) {
      return cache.capabilities(forServer: serverId)
    }

    retries.removeValue(forKey: serverId)?.cancel()
    let request = Task {
      defer {
        if !Task.isCancelled { self.requests[target] = nil }
      }
      return try await self.fetchCatalog(target, cache: cache, fetch: fetch)
    }
    requests[target] = request
    return try await request.value
  }

  private func fetchCatalog(
    _ target: Target, cache: ConfigOptionCache, fetch: @escaping Fetch
  ) async throws -> [ServerHarnessCapability]? {
    do {
      let response = try await fetch(nil)
      guard !Task.isCancelled else { return nil }
      let catalog = cache.storeCapabilityResponse(response, forServer: target.serverId, cwd: target.cwd)
      schedule(Self.failedChecks(in: catalog), target: target, cache: cache, fetch: fetch)
      return catalog
    } catch {
      guard !Task.isCancelled else { return nil }
      schedule(.catalog, target: target, cache: cache, fetch: fetch)
      throw error
    }
  }

  private func schedule(_ retry: Retry?, target: Target, cache: ConfigOptionCache, fetch: @escaping Fetch) {
    let serverId = target.serverId
    retries.removeValue(forKey: serverId)?.cancel()
    guard var remaining = retry else {
      cache.noteCatalogComplete(forServer: serverId, cwd: target.cwd)
      return
    }

    cache.markCatalogStale(forServer: serverId)
    retries[serverId] = Task { [weak cache, clock] in
      defer {
        if !Task.isCancelled { self.retries[serverId] = nil }
      }
      for delay in Self.retryDelays {
        guard (try? await clock.sleep(for: delay)) != nil, let cache else { return }
        let next = await self.retry(remaining, target: target, cache: cache, fetch: fetch)
        guard !Task.isCancelled else { return }
        guard let next else {
          cache.noteCatalogComplete(forServer: serverId, cwd: target.cwd)
          return
        }
        remaining = next
      }
    }
  }

  private func retry(
    _ retry: Retry, target: Target, cache: ConfigOptionCache, fetch: Fetch
  ) async -> Retry? {
    switch retry {
    case .catalog:
      guard let response = try? await fetch(nil), !Task.isCancelled else { return .catalog }
      let catalog = cache.storeCapabilityResponse(response, forServer: target.serverId, cwd: target.cwd)
      return Self.failedChecks(in: catalog)
    case .harnesses(let ids):
      var failing: [String] = []
      for id in ids {
        guard !Task.isCancelled else { return nil }
        let response = try? await fetch(id)
        guard !Task.isCancelled else { return nil }
        guard let capability = response?.first(where: { $0.harness.id == id }),
          capability.inspectionFailed != true, capability.harness.enabled, capability.harness.isReady,
          !capability.configOptions.isEmpty
        else {
          failing.append(id)
          continue
        }
        cache.store(capability, forServer: target.serverId)
        cache.storeSkills(from: [capability], forServer: target.serverId, cwd: target.cwd)
      }
      return failing.isEmpty ? nil : .harnesses(failing)
    }
  }

  private static func failedChecks(in catalog: [ServerHarnessCapability]) -> Retry? {
    let ids = catalog.filter { $0.inspectionFailed == true }.map(\.harness.id)
    return ids.isEmpty ? nil : .harnesses(ids)
  }
}
