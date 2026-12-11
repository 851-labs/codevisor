import Foundation

@MainActor
final class NavigationCacheStore {
  private(set) var caches: [String: MachineNavigationCache] = [:]
  private(set) var generations: [String: UInt64] = [:]
  private let clientCache: ClientCache?

  init(preloaded: [String: MachineNavigationCache]? = nil, clientCache: ClientCache? = nil) {
    self.clientCache = clientCache
    caches = preloaded ?? Self.loadCaches(from: clientCache)
  }

  nonisolated static func loadCaches(from clientCache: ClientCache?) -> [String: MachineNavigationCache] {
    let snapshots = clientCache?.loadNavigation() ?? [:]
    return snapshots.reduce(into: [:]) { caches, entry in
      caches[entry.key] = MachineNavigationCache(machineId: entry.key, snapshot: entry.value)
    }
  }

  nonisolated static func loadLaunchPreviews(from clientCache: ClientCache?) -> [String: MachineNavigationCache] {
    let previews = clientCache?.loadNavigationPreview() ?? [:]
    return previews.reduce(into: [:]) { caches, entry in
      caches[entry.key] = MachineNavigationCache(machineId: entry.key, preview: entry.value)
    }
  }

  func completeLaunchPreviews() async -> Bool {
    guard let clientCache, caches.values.contains(where: \.isLaunchPreview) else { return false }

    let complete = await Self.completeCaches(from: clientCache)
    var completed = false
    for (machineId, cache) in complete where caches[machineId]?.isLaunchPreview == true {
      caches[machineId] = cache
      generations[machineId, default: 0] &+= 1
      completed = true
    }
    return completed
  }

  @concurrent
  private nonisolated static func completeCaches(
    from clientCache: ClientCache
  ) async -> [String: MachineNavigationCache] {
    await clientCache.completeNavigation().reduce(into: [:]) { caches, entry in
      caches[entry.key] = MachineNavigationCache(machineId: entry.key, snapshot: entry.value)
    }
  }

  func useCloudCopies(_ copies: [MachineNavigationCache]) -> Bool {
    let wanted = Dictionary(copies.map { ($0.machineId, $0) }, uniquingKeysWith: { first, _ in first })
    var changed = false
    for (machineId, cache) in caches where cache.isCloudCopy && wanted[machineId] == nil {
      caches.removeValue(forKey: machineId)
      generations[machineId, default: 0] &+= 1
      changed = true
    }
    for (machineId, copy) in wanted {
      guard let current = caches[machineId] else {
        caches[machineId] = copy
        generations[machineId, default: 0] &+= 1
        changed = true
        continue
      }
      guard current.isCloudCopy, current.snapshot != copy.snapshot else { continue }
      caches[machineId] = copy
      generations[machineId, default: 0] &+= 1
      changed = true
    }
    return changed
  }

  func set(_ cache: MachineNavigationCache) {
    caches[cache.machineId] = cache
    generations[cache.machineId, default: 0] &+= 1
    clientCache?.recordNavigation(cache.snapshot, machineId: cache.machineId)
  }

  func remove(machineId: String) {
    guard caches.removeValue(forKey: machineId) != nil else { return }

    generations[machineId, default: 0] &+= 1
    clientCache?.forgetMachine(machineId)
  }
}
