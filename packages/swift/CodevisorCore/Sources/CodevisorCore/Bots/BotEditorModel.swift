import Foundation
import Observation

@MainActor
@Observable
public final class BotEditorModel {
  public let target: BotEditorTarget
  public var name: String
  public var mascot: ServerBotMascot
  public var movesAgents = true
  public internal(set) var serverId: String
  public private(set) var sandboxTarget: SandboxTarget?
  private var launch: BotSandboxLaunch?
  public private(set) var models: BotModelSelection?
  public let mascotOptions = BotMascotOptions.bundled
  public private(set) var isSaving = false
  public private(set) var didSave = false
  public private(set) var createdBot: Bot?
  public private(set) var errorMessage: String?
  public private(set) var changingProjectIds: Set<UUID> = []
  public let projectSetup: BotProjectSetup
  private var addingProjectIds: [UUID] = []
  @ObservationIgnored private let environment: AppEnvironment
  @ObservationIgnored private let botId = UUID()

  public init(target: BotEditorTarget, environment: AppEnvironment) {
    self.target = target
    self.environment = environment
    projectSetup = BotProjectSetup(environment: environment)
    switch target {
    case .create:
      name = ""
      serverId = environment.defaultComposerServerId
      mascot = Self.newMascot(on: environment.defaultComposerServerId, environment: environment)
    case let .edit(bot):
      name = bot.name
      serverId = bot.serverId
      mascot = Self.startingMascot(of: bot, environment: environment)
    case let .fork(bot):
      name = "\(bot.name)\(Self.forkSuffix)"
      serverId = environment.bots.botMachines.first { $0.id == bot.serverId }?.id ?? environment.defaultComposerServerId
      mascot = Self.startingMascot(of: bot, environment: environment)
    }
  }

  private static func startingMascot(of bot: Bot, environment: AppEnvironment) -> ServerBotMascot {
    guard let saved = bot.mascot else { return newMascot(on: bot.serverId, environment: environment) }
    return BotMascotOptions.bundled.drawable(saved)
  }

  private static func newMascot(on serverId: String, environment: AppEnvironment) -> ServerBotMascot {
    BotMascotOptions.bundled.nextMascot(afterBotCount: environment.bots.recordsByServer[serverId]?.count ?? 0)
  }

  private static let forkSuffix = " (fork)"

  public struct ModelCatalogKey: Hashable {
    let serverId: String
    let revision: UInt64
  }

  public var editedBot: Bot? {
    if case let .edit(bot) = target { return bot }
    return nil
  }

  public var forkedBot: Bot? {
    if case let .fork(bot) = target { return bot }
    return nil
  }

  public var transferAgentsDetail: String {
    let source = forkedBot?.name ?? "this bot"
    let fork = trimmedName.isEmpty ? "the new bot" : trimmedName
    return "All agents belonging to \(source) will be transferred to \(fork)."
  }

  public var canChangeMachine: Bool {
    switch target {
    case .create, .fork: true
    case .edit: false
    }
  }

  public var symbolName: String {
    editedBot?.symbolName ?? BotIcon.fallback.systemImage
  }

  public var trimmedName: String {
    name.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  public var machines: [CodevisorMachine] {
    environment.bots.botMachines
  }

  public var machineName: String {
    sandboxTarget?.profileName ?? environment.machines.sandboxProfile(forMachineId: serverId)?.name
      ?? environment.machines.fleetMachineName(for: serverId) ?? "No machine"
  }

  public var sandboxChoices: [SandboxProfileChoice] {
    environment.machines.sandboxProfiles.choices(for: serverId)
  }

  public var sandboxAvailability: SandboxProfileAvailability? {
    guard let sandboxTarget else { return nil }
    return sandboxChoices.first { $0.target == sandboxTarget }?.availability
      ?? .unavailable("Select another profile")
  }

  public var sandboxNotice: String? {
    guard let sandboxTarget else { return nil }
    if let launch { return launch.status }
    if let reason = sandboxTarget.unavailableMessage(sandboxAvailability) { return reason }
    switch sandboxAvailability {
    case .checking: return "Checking availability…"
    default: return "This bot will run in a new \(sandboxTarget.machineNoun)."
    }
  }

  public var canCancel: Bool { !isSaving || launch?.canCancel == true }
  public var needsWorkspaceLink: Bool { launch?.pendingBot != nil }

  public func cancelStartup() {
    launch?.cancel()
  }

  public func selectMachine(_ id: String) {
    guard canChangeMachine, !isSaving, !needsWorkspaceLink, machines.contains(where: { $0.id == id }) else { return }
    sandboxTarget = nil
    serverId = id
    errorMessage = nil
  }

  public func selectSandbox(_ id: String) {
    guard canChangeMachine, !isSaving, !needsWorkspaceLink, let choice = sandboxChoices.first(where: { $0.id == id })
    else { return }
    sandboxTarget = choice.target
    errorMessage = nil
  }

  public var eligibleProjects: [Project] {
    environment.projectList.fleetActiveProjects.filter {
      $0.serverId == serverId && !$0.isScratch && $0.isGitRepository
    }
  }

  public var projectIds: [UUID] {
    guard let bot = currentBot else { return [] }
    let saved = bot.record.projects.compactMap { UUID(uuidString: $0.projectId) }
    return saved + addingProjectIds.filter { !saved.contains($0) }
  }

  public var showsProjects: Bool {
    editedBot != nil
  }

  public func canRemoveProject(_ id: UUID) -> Bool {
    !changingProjectIds.contains(id)
  }

  private var currentBot: Bot? {
    editedBot.map { environment.bots.bot(serverId: $0.serverId, id: $0.id) ?? $0 }
  }

  public var selectedProjects: [Project] {
    projectIds.compactMap { id in eligibleProjects.first { $0.id == id } }
  }

  public var addableProjectGroups: [ProjectGroup] {
    environment.projectList.fleetActiveProjectGroupsByWorkspaceRecency(environment.workspaces.loadAll())
      .filter(canAdd)
  }

  private func canAdd(_ group: ProjectGroup) -> Bool {
    guard let member = group.member(on: serverId) else { return group.isGitRepository }
    return member.isGitRepository && !projectIds.contains(member.id)
  }

  public var projectCount: Int {
    projectIds.count
  }

  public var canSave: Bool {
    guard !trimmedName.isEmpty, !isSaving, !didSave else { return false }
    if editedBot != nil || needsWorkspaceLink { return true }
    guard models?.serverId == serverId, models?.harnessId != nil, models?.isResolving == false else { return false }
    if sandboxTarget != nil { return sandboxAvailability == .available }
    guard machines.contains(where: { $0.id == serverId }) else { return false }
    return environment.machines.availability(for: serverId) == .ready
  }

  public func addProject(_ id: UUID) async {
    guard !projectIds.contains(id), let bot = currentBot else { return }
    addingProjectIds.append(id)
    await changeProject(id) { try await $0.addProject(id, to: bot) }
    addingProjectIds.removeAll { $0 == id }
  }

  public func addProject(from group: ProjectGroup) async {
    guard let member = group.member(on: serverId) else { return await cloneProject(group) }

    await addProject(member.id)
  }

  private func cloneProject(_ group: ProjectGroup) async {
    await projectSetup.clone(group, to: serverId) { [weak self] project in
      Task { await self?.addNewProject(project) }
    }
  }

  public func addNewProject(_ project: Project) async {
    let client = environment.machines.client(for: project.serverId)
    await environment.projectList.refreshFromServer(serverId: project.serverId, client: client)
    guard project.serverId == serverId else { return }
    guard await Self.isGitRepository(project, on: client) != false else {
      errorMessage = "\(project.name) isn't a git repository, so a bot can't use it."
      return
    }

    await addProject(project.id)
  }

  private static func isGitRepository(_ project: Project, on client: any CodevisorServerClienting) async -> Bool? {
    guard let listed = try? await client.listProjects() else { return nil }

    let match = listed.first { $0.id.caseInsensitiveCompare(project.id.uuidString) == .orderedSame }
    return (try? match?.project(serverId: project.serverId))?.isGitRepository
  }

  public func removeProject(_ id: UUID) async {
    guard let bot = currentBot, projectIds.contains(id), canRemoveProject(id) else { return }
    await changeProject(id) { try await $0.removeProject(id, from: bot) }
  }

  private func changeProject(_ id: UUID, _ change: (BotListModel) async throws -> Void) async {
    changingProjectIds.insert(id)
    errorMessage = nil
    defer { changingProjectIds.remove(id) }
    do {
      try await change(environment.bots)
    } catch {
      errorMessage = ErrorReporter.userFacingMessage(for: error)
    }
  }

  public var modelCatalogKey: ModelCatalogKey {
    ModelCatalogKey(serverId: serverId, revision: environment.harnessCatalogRevision(for: serverId))
  }

  public func loadModels() async {
    guard editedBot == nil else { return }
    let selection = reusableModels ?? makeModelSelection()
    models = selection.harnesses.isEmpty ? nil : selection
    await selection.load()
    guard selection.serverId == serverId else { return }
    models = selection
  }

  private var reusableModels: BotModelSelection? {
    models?.serverId == serverId ? models : nil
  }

  private func makeModelSelection() -> BotModelSelection {
    BotModelSelection(
      serverId: serverId,
      client: environment.machines.client(for: serverId),
      configCache: environment.configCache,
      composerDefaults: environment.composerDefaults
    )
  }

  @discardableResult
  public func save() async -> Bool {
    guard canSave else { return false }
    isSaving = true
    errorMessage = nil
    defer {
      isSaving = false
      if didSave || !needsWorkspaceLink { launch = nil }
    }
    do {
      guard try await saveTarget() else { return false }
      didSave = true
      return true
    } catch {
      errorMessage = ErrorReporter.userFacingMessage(for: error)
      return false
    }
  }

  private func saveTarget() async throws -> Bool {
    if let bot = editedBot {
      try await environment.bots.update(bot, ServerUpdateBotRequest(name: trimmedName, mascot: mascot))
      return true
    }
    if let launch, needsWorkspaceLink {
      createdBot = try await launch.claim()
      return true
    }
    guard let models, let harnessId = models.harnessId else { return false }
    let agent = ComposerSelectionIntent(
      harnessId: harnessId, configValues: models.configSelections, modelValue: models.modelOption?.currentValue)
    if let forkedBot, sandboxTarget == nil, !(await canCloneProjects(of: forkedBot)) { return false }
    if let sandboxTarget {
      let launch = try BotSandboxLaunch(machines: environment.machines, composerId: serverId, target: sandboxTarget)
      self.launch = launch
      createdBot = try await launch.run(name: trimmedName, botId: botId, agent: agent) { destination in
        try await create(on: destination, agent: agent)
      }
    } else {
      createdBot = try await create(on: serverId, agent: agent)
    }
    return true
  }

  private func create(on destination: String, agent: ComposerSelectionIntent) async throws -> Bot {
    if let bot = forkedBot {
      return try await fork(bot, to: destination, agent: agent)
    }
    return try await environment.bots.create(
      ServerCreateBotRequest(
        id: botId.uuidString.lowercased(),
        name: trimmedName,
        symbolName: symbolName,
        mascot: mascot,
        harnessId: agent.harnessId,
        configSelections: agent.configValues,
        projectIds: []
      ),
      on: destination
    )
  }

  private func fork(_ bot: Bot, to destination: String, agent: ComposerSelectionIntent) async throws -> Bot {
    return try await environment.bots.fork(
      bot,
      ServerForkBotRequest(
        id: botId.uuidString.lowercased(),
        name: trimmedName,
        mascot: mascot,
        harnessId: agent.harnessId,
        configSelections: agent.configValues,
        moveAgents: movesAgents
      ),
      to: destination
    )
  }

  private func canCloneProjects(of bot: Bot) async -> Bool {
    for group in projectGroupsMissing(from: bot) {
      let canClone = await projectSetup.canClone(group, to: serverId) { [weak self] in
        Task { await self?.save() }
      }
      guard canClone else { return false }
    }
    return true
  }

  private func projectGroupsMissing(from bot: Bot) -> [ProjectGroup] {
    guard serverId != bot.serverId else { return [] }

    let projectList = environment.projectList
    let ids = Set(bot.record.projects.compactMap { UUID(uuidString: $0.projectId) })
    return projectList.fleetActiveProjects
      .filter { $0.serverId == bot.serverId && ids.contains($0.id) }
      .compactMap { projectList.fleetProjectGroup(containing: $0) }
      .filter { $0.member(on: serverId) == nil }
  }
}
