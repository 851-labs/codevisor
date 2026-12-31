import Foundation
import Observation
import ACPKit

@MainActor
@Observable
public final class AppEnvironment {
  public let projectList: ProjectListModel
  public let attentionCoordinator: SessionAttentionCoordinator
  public let configCache: ConfigOptionCache
  public let composerDefaults: ComposerDefaultsStore
  public let composerDrafts: ComposerDraftStore
  public let settings: AppSettingsModel
  public let machines: MachineController
  public let accountMachineCount: AccountMachineCount
  public let cloud: CloudAccountController
  public let directMachineAdoption: DirectMachineCloudAdoption
  public let pluginAccess: PluginAccessController
  public let localServer: (any LocalServerControlling)?
  public let appUpdate: AppUpdateModel
  public let updateCenter: UpdateCenter
  public let configSync: ConfigSync
  public let bots: BotListModel
  public let botThreads: BotThreadsModel
  public let feed: FeedModel
  public let voiceCalls: VoiceCallCenter
  public let botSections: CustomSectionStore
  public let workspaceSections: CustomSectionStore
  public let sandboxSettings = SandboxSettingsModel()
  public let cloudArchives: CloudArchivedSandboxes
  public let networkPath = NetworkPathMonitor()
  @ObservationIgnored public let pendingSends = PendingSendHolder()

  @ObservationIgnored var projectRecommendationCache: [String: [ProjectRecommendation]] = [:]
  @ObservationIgnored var failedDialRefresh = CloudRosterRefreshThrottle()
  @ObservationIgnored let cloudProjects = CloudProjectCopy()
  @ObservationIgnored public var onSessionStateChanged: ((ChatSession, Int?) -> Void)?
  @ObservationIgnored public var onDeleteAllData: (@MainActor () -> Void)?
  @ObservationIgnored var clientPreferenceSync: ClientPreferenceSync?
  @ObservationIgnored var featureFlagSync: FeatureFlagSync?
  @ObservationIgnored var privacySettingsSync: PrivacySettingsSync?
  @ObservationIgnored let harnessNotices = HarnessNoticeCenter()
  @ObservationIgnored var localServerDirectPathsSync: Task<Void, Never>?
  public let paneGroups: any PaneGroupRepository
  public let workspaces: any WorkspaceRepository
  public let navigationStore: NavigationStore
  public let clientCache: ClientCache?
  public let workspaceSync: WorkspaceSyncModel
  let harnessServiceOverride: (any HarnessServicing)?
  var harnessCatalogRevisions: [String: UInt64] = [:]
  var mcpStateRevisions: [String: UInt64] = [:]
  public internal(set) var pluginAccountsRevision: UInt64 = 0
  public let preferences: ClientPreferences
  public let now: @MainActor () -> Date

  public init(
    navigationPersistence: any PersistenceStore = InMemoryStore(),
    launchSnapshot: ClientLaunchSnapshot? = nil,
    clientCache: ClientCache? = nil,
    configCache: ConfigOptionCache,
    composerDefaults: ComposerDefaultsStore? = nil,
    composerDrafts: ComposerDraftStore? = nil,
    settings: AppSettingsModel,
    machineStore: any PersistenceStore = InMemoryStore(),
    cloudCredentialStore: (any CloudCredentialStore)? = nil,
    paneGroups: any PaneGroupRepository = DefaultPaneGroupRepository(store: InMemoryStore()),
    localServer: (any LocalServerControlling)? = nil,
    appUpdate: AppUpdateModel? = nil,
    harnessService: (any HarnessServicing)? = nil,
    machineClientFactory: MachineController.ClientFactory? = nil,
    preferences: ClientPreferences = .shared,
    now: @escaping @MainActor () -> Date = { Date() }
  ) {
    self.preferences = preferences
    self.now = now
    self.harnessServiceOverride = harnessService
    self.paneGroups = paneGroups
    self.clientCache = clientCache
    cloudArchives = CloudArchivedSandboxes(cache: clientCache)
    let navigationStore = Self.navigationStore(
      persistence: navigationPersistence, launchSnapshot: launchSnapshot, clientCache: clientCache)
    self.navigationStore = navigationStore
    let workspaces = ProjectedWorkspaceRepository(store: navigationStore)
    self.workspaces = workspaces
    self.appUpdate =
      appUpdate
      ?? AppUpdateModel(
        currentVersion: AppUpdateModel.bundleVersion(),
        currentBuildNumber: AppUpdateModel.bundleBuildNumber(),
        allowsAlphaUpdates: settings.alphaUpdatesEnabled
      )
    self.projectList = ProjectListModel()
    projectList.navigationStore = navigationStore
    self.attentionCoordinator = SessionAttentionCoordinator(projectList: projectList)
    self.workspaceSync = WorkspaceSyncModel(repository: workspaces, projectList: projectList)
    workspaceSync.navigationStore = navigationStore
    navigationStore.attach(projectList: projectList, repository: workspaces)
    self.configCache = configCache
    self.composerDefaults = composerDefaults ?? ComposerDefaultsStore(store: InMemoryStore())
    self.composerDrafts = composerDrafts ?? ComposerDraftStore(store: InMemoryStore())
    self.settings = settings
    self.localServer = localServer
    self.machines = MachineController(
      store: machineStore,
      projectList: projectList,
      workspaceSync: workspaceSync,
      localServer: localServer,
      clientFactory: machineClientFactory, fileCache: clientCache
    )
    accountMachineCount = AccountMachineCount(machines: machines, preferences: preferences)
    updateCenter = UpdateCenter(machines: machines, appUpdate: self.appUpdate, now: now)
    configSync = ConfigSync(machines: machines)
    bots = BotListModel(machines: machines, navigationStore: navigationStore, store: navigationPersistence)
    botThreads = BotThreadsModel(machines: machines)
    feed = FeedModel(machines: machines, preferences: preferences)
    voiceCalls = VoiceCallCenter(machines: machines)
    botSections = CustomSectionStore(configSync: configSync, namespace: CustomSectionStore.botNamespace)
    workspaceSections = CustomSectionStore(configSync: configSync, namespace: CustomSectionStore.workspaceNamespace)
    self.cloud = CloudAccountController(credentialStore: cloudCredentialStore ?? InMemoryCloudCredentialStore())
    self.pluginAccess = PluginAccessController(cloud: cloud, store: machineStore)
    self.directMachineAdoption = DirectMachineCloudAdoption(store: machineStore)
    configureServices()
  }

  private static func navigationStore(
    persistence: any PersistenceStore, launchSnapshot: ClientLaunchSnapshot?, clientCache: ClientCache?
  ) -> NavigationStore {
    NavigationStoreMigration.runIfNeeded(store: persistence, machineIds: [CodevisorMachine.local.id])
    return NavigationStore(store: persistence, launchSnapshot: launchSnapshot, clientCache: clientCache)
  }

  private func configureServices() {
    machines.cloudProvider = cloud
    sandboxSettings.onCatalogChanged = { [weak machines] in
      machines?.sandboxAvailabilityRevision += 1
      machines?.sandboxSettingsRevision += 1
    }
    cloudArchives.connect(
      to: { [weak self] in self?.cloud },
      machineHolds: { [weak self] in self?.navigationStore.workspaceEntries.holds($0) ?? false },
      machineOf: { [weak self] in self?.machineHolding(project: $0) ?? "" },
      publish: { [weak self] in self?.navigationStore.workspaceEntries.setKept($0) })
    cloudProjects.connect(
      to: { [weak self] in self?.cloud },
      publish: { [weak self] in self?.navigationStore.useCloudProjects($0) })
    if localServer != nil {
      cloud.localServerClient = machines.client(for: CodevisorMachine.local.id)
    }
    cloud.onLocalMachineRegistrationResolved = { [weak self] deviceId in
      self?.machines.adoptLocalCloudIdentity(deviceId: deviceId)
    }
    cloud.onSignedOut = { [weak self] in
      self?.sandboxSettings.reset()
      self?.navigationStore.useCloudProjects([])
      self?.machines.handleCloudAccountSignedOut()
    }
    cloud.onHubConnectionChanged = { [weak self] isConnected in
      self?.machines.cloudConnectionChanged(isConnected: isConnected)
    }
    machines.cloudConnectionChanged(isConnected: cloud.isHubConnected)
    cloud.directPaths.onPipeUp = { [weak self] deviceId in
      self?.machines.cloudMachineBecameReachable(deviceId: deviceId)
    }
    networkPath.onOnlineChange = { [weak self] isOnline in
      self?.machines.deviceNetworkChanged(isOnline: isOnline)
    }
    applyLocalNetworkAccess()
    wireAppUpdateRequests()
    wireCloudRefreshAndAdoption()
    projectList.showsImportedSessions = settings.importExternalSessions
    machines.serverUpdateChannel = settings.alphaUpdatesEnabled ? .alpha : .stable
    reportReleaseChannel(alpha: settings.alphaUpdatesEnabled)
    wireHarnessAndConfigurationSync()
    applyBootSyncState()
    wireResourceChangeCallbacks()
    backfillComposerDefaultsFromPersistedState()
    if self.composerDefaults.lastNewWorkspaceServerId == nil,
      machines.machine(for: machines.selectedMachineId) != nil
    {
      self.composerDefaults.rememberNewWorkspaceServer(serverId: machines.selectedMachineId)
    }
  }

  private func wireAppUpdateRequests() {
    localServer?.onUpdateRequested = { [weak self] in
      Task { @MainActor in await self?.appUpdate.installUpdateUnattended() }
    }
  }

  private func wireCloudRefreshAndAdoption() {
    cloud.directPaths.onDialFailed = { [weak self] _ in
      guard let self, self.failedDialRefresh.allowsRefresh(at: .now) else { return }
      Task { await self.cloud.refreshCloudMachines() }
    }
    cloud.onMachinesRefreshed = { [weak self] in
      if let access = self?.pluginAccess { Task { try? await access.syncConsent() } }
      self?.machines.reconcileCloudSelection()
      self?.machines.pruneDeadCloudRecords()
      self?.machines.applyCloudPresence()
      if let archives = self?.cloudArchives { Task { await archives.machinesChanged() } }
      if let projects = self?.cloudProjects { Task { await projects.refresh() } }
      if let self, self.directMachineAdoption.hasPendingMachines {
        Task { await self.directMachineAdoption.adoptPendingMachines(cloud: self.cloud) }
      }
    }
    directMachineAdoption.onSettled = { [weak self] oldId, cloudId in
      guard let self else { return }
      self.projectList.removeAllRecords(serverId: oldId)
      if let cloudId, self.composerDefaults.lastNewWorkspaceServerId == oldId {
        self.composerDefaults.rememberNewWorkspaceServer(
          serverId: cloudId,
          sandboxProfileId: self.composerDefaults.lastNewWorkspaceSandboxProfileId
        )
      }
    }
  }

  private func wireHarnessAndConfigurationSync() {
    updateCenter.listedHarnessIds = { [configSync] in
      guard configSync.hasSnapshot(namespace: "harnesses") else { return nil }
      return Set(HarnessFleet.settings(configSync).map(\.id))
    }
    machines.onHarnessLifecycleChanged = { [weak self] in self?.noteHarnessLifecycle(onServer: $0) }
    machines.onHarnessAuthChanged = { [weak self] in self?.harnessCatalogDidChange(onServer: $0) }
    machines.onSyncChanged = { [weak self] in
      self?.notePluginAccountsChange(namespace: $1.namespace)
      self?.configSync.applyRemoteChange(namespace: $1.namespace, entries: $1.entries, fromMachine: $0)
    }
    configSync.onNamespaceChanged = { [weak self] in self?.applySyncedNamespace($0) }
    configSync.startPeriodicSweep()
    configSync.onHarnessCatalogChanged = { [weak self] in
      self?.harnessCatalogDidChange(onServer: $0)
    }
    machines.onMachineConnected = { [weak self] in self?.noteMachineConnected($0) }
    machines.onHarnessNotice = { [weak self] in self?.showHarnessNotice($0) }
    machines.onSessionStateChanged = { [weak self] in self?.onSessionStateChanged?($0, $1) }
  }

  private func wireResourceChangeCallbacks() {
    machines.onMcpStateChanged = { [weak self] in self?.mcpStateDidChange(onServer: $0) }
    machines.onBotsChanged = { [weak self] serverId in
      guard let bots = self?.bots else { return }
      Task { await bots.refresh(serverId: serverId) }
    }
    botThreads.botLookup = { [weak self] serverId, botId in self?.bots.bot(serverId: serverId, id: botId) }
    machines.onThreadMessage = { [weak self] serverId, posted in
      self?.botThreads.receive(posted, serverId: serverId)
    }
    machines.onFeedChanged = { [weak self] serverId, change in
      guard let feed = self?.feed else { return }
      Task { await feed.receive(change, from: serverId) }
    }
  }

  private func backfillComposerDefaultsFromPersistedState() {
    var latestByServer: [String: ChatSession] = [:]
    for session in projectList.sessions where session.origin == .codevisor {
      let previous = latestByServer[session.serverId]
      if previous == nil || session.createdAt > previous!.createdAt {
        latestByServer[session.serverId] = session
      }
    }
    for session in latestByServer.values {
      composerDefaults.backfillNewWorkspaceDefaults(
        serverId: session.serverId,
        projectId: session.projectId,
        createsWorktree: session.worktreeName?.isEmpty == false
      )
    }
  }

  public func importSessions(_ imported: [ImportedSession], into project: Project) {
    projectList.importSessions(imported, into: project)
    settings.setImportExternalSessions(true)
    projectList.showsImportedSessions = true
  }

  public func deleteAllData() {
    Analytics.setEnabled(false)
    Diagnostics.setEnabled(false)
    stopForDeviceDataDeletion()
    onDeleteAllData?()
  }

  private func stopForDeviceDataDeletion() {
    networkPath.onOnlineChange = nil
    configSync.stopPeriodicSweep()
    machines.stopEventSync()
    cloud.forgetSessionOnThisDevice()
  }

  public func syncPrivacySettings() {
    let sync = PrivacySettingsSync(settings: settings, configSync: configSync)
    privacySettingsSync = sync
    sync.start()
    applySyncedPrivacySettings()
  }

  public func setShareAnalytics(_ enabled: Bool) {
    applyShareAnalytics(enabled)
    privacySettingsSync?.publish(.shareAnalytics, enabled: enabled)
  }

  public func setShareCrashReports(_ enabled: Bool) {
    applyShareCrashReports(enabled)
    privacySettingsSync?.publish(.shareCrashReports, enabled: enabled)
  }

  func applySyncedPrivacySettings() {
    guard let sync = privacySettingsSync else { return }
    if let enabled = sync.syncedValue(.shareAnalytics), enabled != settings.shareAnalytics {
      applyShareAnalytics(enabled)
    }
    if let enabled = sync.syncedValue(.shareCrashReports), enabled != settings.shareCrashReports {
      applyShareCrashReports(enabled)
    }
  }

  private func applyShareAnalytics(_ enabled: Bool) {
    settings.setShareAnalytics(enabled)
    Analytics.setEnabled(enabled)
  }

  private func applyShareCrashReports(_ enabled: Bool) {
    settings.setShareCrashReports(enabled)
    Diagnostics.setEnabled(enabled)
  }

  public var telemetryContext: TelemetryContext {
    let flags = configSync.entries(namespace: FeatureFlagSync.namespace)
      .filter { $0.deleted != true && $0.value == .bool(true) }
      .map(\.key)
    return TelemetryContext(enabledFlags: flags, updateChannel: settings.alphaUpdatesEnabled ? "alpha" : "stable")
  }

  public func refreshTelemetryContext() {
    let context = telemetryContext
    Analytics.setContext(context)
    Diagnostics.setContext(context)
  }

  public static func preview(
    seedProjects: [Project] = AppEnvironment.sampleProjects,
    seedSessions: [ChatSession] = AppEnvironment.sampleSessions,
    seedCloudMachines: [CloudMachine] = [],
    seedCapabilities: [ServerHarnessCapability] = []
  ) -> AppEnvironment {
    let settings = AppSettingsModel(store: InMemoryStore())
    let machineStore = InMemoryStore()
    settings.completeOnboarding(importExternalSessions: false)
    settings.setShareAnalytics(false)
    settings.setShareCrashReports(false)
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()),
      settings: settings,
      machineStore: machineStore,
      harnessService: PreviewHarnessService(),
      machineClientFactory: { _ in PreviewServerClient(harnessCapabilities: seedCapabilities) }
    )
    if !seedCloudMachines.isEmpty {
      environment.machines.cloudProvider = PreviewCloudMachines(cloudMachines: seedCloudMachines)
    }
    for project in seedProjects {
      environment.navigationStore.enqueue(.upsertProject(project), machineId: project.serverId)
    }
    for session in seedSessions {
      environment.navigationStore.enqueue(.upsertSession(session, workspaceId: nil), machineId: session.serverId)
    }
    return environment
  }

  public func markNavigationCurrentForPreview(machineIds: [String]) {
    for machineId in machineIds {
      machines.connection(for: machineId).navigationSyncState = .current
    }
  }

  public static let sampleProjects: [Project] = [
    Project.fromFolder(
      URL(fileURLWithPath: "/Users/me/src/Codevisor"), createdAt: Date(timeIntervalSince1970: 2_000)),
    Project.fromFolder(
      URL(fileURLWithPath: "/Users/me/src/website"), createdAt: Date(timeIntervalSince1970: 1_000)),
    Project.fromFolder(URL(fileURLWithPath: "/Users/me/src/scratch"), createdAt: Date(timeIntervalSince1970: 750)),
  ]

  public static let sampleSessions: [ChatSession] = [
    ChatSession(
      projectId: sampleProjects[0].id,
      harnessId: "claude-code",
      agentSessionId: "preview-1",
      title: "Fix onboarding crash",
      createdAt: Date(timeIntervalSinceNow: -9_000),
      updatedAt: Date(timeIntervalSinceNow: -1_800)
    ),
    ChatSession(
      projectId: sampleProjects[0].id,
      harnessId: "codex",
      agentSessionId: "preview-2",
      title: "Add dark mode support",
      createdAt: Date(timeIntervalSinceNow: -172_800),
      updatedAt: Date(timeIntervalSinceNow: -86_400)
    ),
    ChatSession(
      projectId: sampleProjects[1].id,
      harnessId: "claude-code",
      agentSessionId: "preview-3",
      title: "Refresh landing page copy",
      createdAt: Date(timeIntervalSinceNow: -432_000),
      updatedAt: Date(timeIntervalSinceNow: -345_600)
    ),
  ]
}

public struct PreviewHarnessService: HarnessServicing {
  public init() {}

  public func readyHarnesses() async -> [ServerHarness] {
    [
      ServerHarness(
        id: "claude-code", name: "Claude Code", symbolName: "sparkle", source: "registry",
        launchKind: "executable", enabled: true,
        readiness: ServerHarnessReadiness(state: "ready")
      ),
      ServerHarness(
        id: "codex", name: "Codex", symbolName: "chevron.left.forwardslash.chevron.right",
        source: "registry", launchKind: "executable", enabled: true,
        readiness: ServerHarnessReadiness(state: "ready")
      ),
    ]
  }

  public func allHarnesses() async -> [ServerHarness] {
    await readyHarnesses() + [
      ServerHarness(
        id: "gemini", name: "Gemini CLI", symbolName: "diamond", source: "registry",
        launchKind: "npx", enabled: true,
        readiness: ServerHarnessReadiness(state: "unavailable", detail: "Not installed")
      ),
      ServerHarness(
        id: "opencode", name: "OpenCode", symbolName: "curlybraces", source: "registry",
        launchKind: "executable", enabled: true,
        readiness: ServerHarnessReadiness(state: "unavailable", detail: "Not installed"),
        installHint: "npm install -g opencode-ai"
      ),
    ]
  }

  public func listSessions(forHarnessId harnessId: String) async throws -> [SessionInfo] {
    [
      SessionInfo(sessionId: "ext-1", cwd: "/Users/me/src/website", title: "Fix the landing page"),
      SessionInfo(sessionId: "ext-2", cwd: "/Users/me/src/Codevisor", title: "Add tests"),
    ]
  }
}
