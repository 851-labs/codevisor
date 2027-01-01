import Foundation
import ACPKit

@MainActor
@Observable
public final class ConfigOptionCache {
  private struct HarnessSkillsKey: Hashable {
    let serverId: String
    let cwd: String
    let harnessId: String
  }

  public struct CodevisorSkillsScope: Hashable, Sendable {
    public let serverId: String
    public let projectId: UUID?
    public let sessionId: UUID?

    public init(serverId: String, projectId: UUID?, sessionId: UUID?) {
      self.serverId = serverId
      self.projectId = projectId
      self.sessionId = sessionId
    }
  }

  private typealias CodevisorSkillsRefresh = (id: UUID, task: Task<Void, Never>)

  @ObservationIgnored private let store: any PersistenceStore
  @ObservationIgnored private let key: String
  @ObservationIgnored private let capabilitiesKey: String
  private var cache: [String: [String: [SessionConfigOption]]]
  private var capabilitiesCache: [String: [ServerHarnessCapability]]
  private var signInRequiredCache: [String: [ServerHarness]] = [:]
  @ObservationIgnored private let refresher: HarnessCatalogRefresher
  @ObservationIgnored private var validatedAt: [String: Date] = [:]
  @ObservationIgnored private var catalogCwds: [String: String] = [:]
  private static let capabilityFreshnessInterval: TimeInterval = 5 * 60
  private var harnessSkillsCache: [HarnessSkillsKey: SessionSkills] = [:]
  private var codevisorSkillsCache: [CodevisorSkillsScope: [ServerComposerSkill]] = [:]
  @ObservationIgnored private var codevisorSkillRefreshes: [CodevisorSkillsScope: CodevisorSkillsRefresh] = [:]

  struct Persisted: Sendable {
    var options: [String: [String: [SessionConfigOption]]] = [:]
    var capabilities: [String: [ServerHarnessCapability]] = [:]
    var signInRequired: [String: [ServerHarness]] = [:]
  }

  @ObservationIgnored private let persistenceOwner = UUID()

  public nonisolated static let defaultKey = "harness-config"

  public convenience init(
    store: any PersistenceStore, key: String = ConfigOptionCache.defaultKey,
    clock: any Clock<Duration> = ContinuousClock()
  ) {
    self.init(store: store, key: key, persisted: Self.loadPersisted(from: store, key: key), clock: clock)
  }

  public convenience init(store: any PersistenceStore, launchSnapshot: ClientLaunchSnapshot?) {
    guard let launchSnapshot else {
      self.init(store: store)
      return
    }
    self.init(store: store, key: Self.defaultKey, persisted: launchSnapshot.configOptions)
  }

  private init(
    store: any PersistenceStore, key: String, persisted: Persisted, clock: any Clock<Duration> = ContinuousClock()
  ) {
    refresher = HarnessCatalogRefresher(clock: clock)
    self.store = store
    self.key = key
    capabilitiesKey = Self.capabilitiesKey(for: key)
    cache = persisted.options
    capabilitiesCache = persisted.capabilities
    signInRequiredCache = persisted.signInRequired
  }

  private nonisolated static func capabilitiesKey(for key: String) -> String { "\(key)-server-capabilities" }
  private nonisolated static func signInRequiredKey(for key: String) -> String { "\(key)-sign-in-required" }

  nonisolated static func loadPersisted(from store: any PersistenceStore, key: String = defaultKey) -> Persisted {
    let decoder = JSONDecoder()
    var persisted = Persisted()
    if let data = store.loadData(forKey: key),
      let decoded = try? decoder.decode([String: [String: [SessionConfigOption]]].self, from: data)
    {
      persisted.options = decoded
    }
    if let data = store.loadData(forKey: capabilitiesKey(for: key)),
      let decoded = try? decoder.decode([String: [ServerHarnessCapability]].self, from: data)
    {
      persisted.capabilities = decoded
    }
    if let data = store.loadData(forKey: signInRequiredKey(for: key)),
      let decoded = try? decoder.decode([String: [ServerHarness]].self, from: data)
    {
      persisted.signInRequired = decoded
    }
    return persisted
  }

  public func options(forHarness harnessId: String, onServer serverId: String) -> [SessionConfigOption] {
    cache[serverId]?[harnessId] ?? []
  }

  public func store(_ options: [SessionConfigOption], forHarness harnessId: String, onServer serverId: String) {
    cache[serverId, default: [:]][harnessId] = options
    persist()
  }

  public func capabilities(forServer serverId: String) -> [ServerHarnessCapability] {
    capabilitiesCache[serverId] ?? []
  }

  public func signInRequired(forServer serverId: String) -> [ServerHarness] {
    signInRequiredCache[serverId] ?? []
  }

  func hasCatalog(forServer serverId: String) -> Bool {
    !capabilities(forServer: serverId).isEmpty || !signInRequired(forServer: serverId).isEmpty
  }

  func refetchCatalog(forServer serverId: String, client: any CodevisorServerClienting) {
    guard hasCatalog(forServer: serverId) else { return }
    let cwd = catalogCwds[serverId] ?? ""
    Task { _ = try? await revalidateCapabilities(forServer: serverId, cwd: cwd, client: client) }
  }

  func noteCatalogComplete(forServer serverId: String, cwd: String) {
    catalogCwds[serverId] = cwd
    validatedAt[serverId] = Date()
  }

  func markCatalogStale(forServer serverId: String) {
    validatedAt[serverId] = nil
  }

  func needsCapabilityRevalidation(forServer serverId: String, cwd: String) -> Bool {
    catalogCwds[serverId] != cwd || needsCapabilityRevalidation(forServer: serverId)
  }

  func needsCapabilityRevalidation(forServer serverId: String) -> Bool {
    guard !capabilities(forServer: serverId).isEmpty, let validation = validatedAt[serverId] else { return true }
    return Date().timeIntervalSince(validation) >= Self.capabilityFreshnessInterval
  }

  public func revalidateMachineCapabilities(
    forServer serverId: String,
    client: any CodevisorServerClienting
  ) async throws -> [ServerHarnessCapability] {
    let revalidated = try await revalidateCapabilities(forServer: serverId, cwd: "", client: client)
    return revalidated ?? capabilities(forServer: serverId)
  }

  public func revalidateCapabilities(
    forServer serverId: String,
    cwd: String,
    client: any CodevisorServerClienting,
    force: Bool = false
  ) async throws -> [ServerHarnessCapability]? {
    try await revalidateCapabilities(forServer: serverId, cwd: cwd, force: force) { harnessId in
      let response = try await client.capabilities(
        cwd: cwd, harnessId: harnessId, configSelections: [:], sessionId: nil, check: force ? .now : .recent)
      return response.harnesses
    }
  }

  func revalidateCapabilities(
    forServer serverId: String,
    cwd: String,
    force: Bool = false,
    fetch: @escaping HarnessCatalogRefresher.Fetch
  ) async throws -> [ServerHarnessCapability]? {
    if !force, !needsCapabilityRevalidation(forServer: serverId, cwd: cwd) {
      return capabilities(forServer: serverId)
    }
    return try await refresher.refresh(cache: self, serverId: serverId, cwd: cwd, force: force, fetch: fetch)
  }

  func storeCapabilityResponse(
    _ response: [ServerHarnessCapability], forServer serverId: String, cwd: String
  ) -> [ServerHarnessCapability] {
    catalogCwds[serverId] = cwd
    storeSkills(from: response, forServer: serverId, cwd: cwd)
    let fetched = response.filter { $0.harness.enabled && $0.harness.isReady }
    signInRequiredCache[serverId] =
      response
      .filter { !$0.harness.enabled && $0.harness.isReady }
      .map(\.harness)
    let merged = preservingUsablePickerData(in: fetched, forServer: serverId)
    store(merged, forServer: serverId)
    return merged
  }

  public func store(_ capabilities: [ServerHarnessCapability], forServer serverId: String) {
    capabilitiesCache[serverId] = capabilities.map(Self.withoutSkills)
    for capability in capabilities {
      cache[serverId, default: [:]][capability.harness.id] = capability.configOptions
    }
    persist()
  }

  public func store(_ capability: ServerHarnessCapability, forServer serverId: String) {
    var capabilities = capabilitiesCache[serverId] ?? []
    let capability = Self.withoutSkills(capability)
    if let index = capabilities.firstIndex(where: { $0.harness.id == capability.harness.id }) {
      capabilities[index] = capability
    } else {
      capabilities.append(capability)
    }
    capabilitiesCache[serverId] = capabilities
    cache[serverId, default: [:]][capability.harness.id] = capability.configOptions
    persist()
  }

  public func invalidateCapabilities(forServer serverId: String) {
    markCatalogStale(forServer: serverId)
    refresher.invalidate(forServer: serverId)
  }

  public func skills(forHarness harnessId: String, onServer serverId: String, cwd: String) -> SessionSkills? {
    harnessSkillsCache[HarnessSkillsKey(serverId: serverId, cwd: cwd, harnessId: harnessId)]
  }

  func storeSkills(from capabilities: [ServerHarnessCapability], forServer serverId: String, cwd: String) {
    for capability in capabilities {
      guard let skills = capability.skills else { continue }
      harnessSkillsCache[HarnessSkillsKey(serverId: serverId, cwd: cwd, harnessId: capability.harness.id)] = skills
    }
  }

  public func codevisorSkills(for scope: CodevisorSkillsScope) -> [ServerComposerSkill] {
    codevisorSkillsCache[scope]
      ?? codevisorSkillsCache[
        CodevisorSkillsScope(serverId: scope.serverId, projectId: scope.projectId, sessionId: nil)
      ] ?? []
  }

  @discardableResult
  func refreshCodevisorSkills(
    for scope: CodevisorSkillsScope,
    fetch: @escaping @Sendable () async throws -> [ServerComposerSkill]
  ) -> Task<Void, Never> {
    if let existing = codevisorSkillRefreshes[scope] { return existing.task }
    let id = UUID()
    let task = Task {
      defer {
        if codevisorSkillRefreshes[scope]?.id == id { codevisorSkillRefreshes[scope] = nil }
      }
      do {
        let skills = try await fetch()
        guard !Task.isCancelled else { return }
        codevisorSkillsCache[scope] = skills
      } catch {
        Log.session.debug(
          "codevisor skills fetch failed: \(String(describing: error), privacy: .public)"
        )
      }
    }
    codevisorSkillRefreshes[scope] = (id, task)
    return task
  }

  private static func withoutSkills(_ capability: ServerHarnessCapability) -> ServerHarnessCapability {
    var stripped = capability
    stripped.skills = nil
    return stripped
  }

  private func preservingUsablePickerData(
    in refreshed: [ServerHarnessCapability],
    forServer serverId: String
  ) -> [ServerHarnessCapability] {
    let stale = Dictionary(
      uniqueKeysWithValues: capabilities(forServer: serverId).map { ($0.harness.id, $0) }
    )
    return refreshed.map { capability in
      guard let previous = stale[capability.harness.id] else { return capability }
      var merged = capability
      if (merged.inspectionFailed == true || merged.configOptions.isEmpty), !previous.configOptions.isEmpty {
        merged.inspectionFailed = true
        merged.configOptions = previous.configOptions
      }
      if merged.modes == nil { merged.modes = previous.modes }
      if merged.supportsGoals == nil { merged.supportsGoals = previous.supportsGoals }
      if merged.supportsSteering == nil { merged.supportsSteering = previous.supportsSteering }
      return merged
    }
  }

  private func persist() {
    let store = store
    let key = key
    let capabilitiesKey = capabilitiesKey
    let signInRequiredKey = Self.signInRequiredKey(for: key)
    let options = cache
    let capabilities = capabilitiesCache
    let signInRequired = signInRequiredCache
    PersistenceEncoding.enqueueLatest(owner: persistenceOwner, key: key) {
      let encoder = PersistenceEncoding.encoder
      do {
        try store.saveData(encoder.encode(options), forKey: key)
      } catch {
        Log.persistence.error(
          "Failed to save \(key, privacy: .public): \(String(describing: error), privacy: .public)")
      }
      try? store.saveData(encoder.encode(signInRequired), forKey: signInRequiredKey)
      do {
        try store.saveData(encoder.encode(capabilities), forKey: capabilitiesKey)
      } catch {
        Log.persistence.error(
          "Failed to save \(capabilitiesKey, privacy: .public): \(String(describing: error), privacy: .public)"
        )
      }
    }
  }
}
