import Foundation
import ACPKit
import os

extension SessionController {
  public var serverAvailability: ServerAvailability {
    machines?.availability(for: project.serverId) ?? .ready
  }

  public var isServerReady: Bool { serverAvailability == .ready }

  public var isPausedForUpdate: Bool {
    updatePauseSubject != nil
  }

  public var updatingName: String {
    guard case let .harness(_, name) = updatePauseSubject else { return "Codevisor" }
    return name
  }

  private var updatePauseSubject: ServerUpdatePauseSubject? {
    machines?.updatePauseSubject(
      machineId: project.serverId,
      sessionId: serverSession?.id,
      harnessId: sessionHarnessId
    )
  }

  private var sessionHarnessId: String? {
    guard let persisted = serverSession?.harnessId, !persisted.isEmpty else { return selectedHarnessId }
    return persisted
  }

  public var sessionCwdURL: URL {
    if let cwd = serverSession?.cwd { return URL(fileURLWithPath: cwd) }
    if let sessionCwdOverride { return URL(fileURLWithPath: sessionCwdOverride) }
    return project.folderURL
  }

  var sessionCwdPath: String {
    serverSession?.cwd ?? sessionCwdOverride ?? project.folderURL.path
  }

  public func retrySessionFailure() async {
    if case .failed = status, hasExistingAgentSession {
      if let failedModel = model, failedModel !== cachedTranscriptModel {
        model = nil
        failedModel.shutdown()
      }
      await retry()
    } else if let model, model !== cachedTranscriptModel {
      await model.retrySessionFailure()
    } else {
      await retry()
    }
  }

  public func connectIfNeeded() async {
    guard presentedThread == nil else { return }
    guard hasSentFirst || hasExistingAgentSession || presentsBotConversation else { return }
    if connectionAttempt.isRunning {
      await connectionAttempt.waitForCompletion()
      return
    }
    guard !isFirstSendConnecting else { return }
    if let model, model !== cachedTranscriptModel {
      await model.reconcileIfStalled()
      return
    }
    guard model == nil || model === cachedTranscriptModel, !isConnecting, let serverSession else { return }
    guard !wantsNewWorktree || sessionCwdOverride != nil, sandboxTarget == nil else { return }
    guard !project.awaitsScratchFolder else { return }
    let persistedHarnessId = serverSession.harnessId
    let harnessId = persistedHarnessId.isEmpty ? selectedHarness?.id : persistedHarnessId
    guard let harnessId, !harnessId.isEmpty else { return }
    let harnessName = selectedHarness?.name ?? harnessId
    connectionAttempt.start(
      harnessName: harnessName,
      connect: { [weak self] in
        guard let self else { throw CancellationError() }
        self.model = try await self.connect(harnessId: harnessId)
      },
      waitForServer: { [weak self] in await self?.waitUntilServerReady() },
      onEvent: { [weak self] in self?.handleConnectionEvent($0) })
    await connectionAttempt.waitForCompletion()
  }

  public func reconcileInFlightTurn() async {
    await model?.reconcileIfInFlight()
  }

  public func reconcileServerSummary(_ session: ChatSession, revision: Int?) async {
    guard let model, model.pendingOptimisticUserMessageIDs.isEmpty else { return }
    if let revision, let applied = model.serverEventCursor, applied >= revision { return }
    let serverFinished = [.idle, .unread, .errored].contains(session.sidebarState)
    guard
      (model.isSending && serverFinished)
        || (hasVisibleTranscript && !model.isSending && session.sidebarState == .inProgress)
    else { return }
    await model.reconcileFromServer()
  }

  private func handleConnectionEvent(_ event: SessionConnectionAttempt.Event) {
    switch event {
    case .starting(let harnessName):
      status = .connecting("Starting \(harnessName)…")
    case .waitingForServer:
      holdInitialHistoryLoadingForServer()
    case .connected:
      status = .idle
    case .cancelled:
      if case .connecting = status { status = .idle }
    case .failed(let message):
      if hasExistingAgentSession {
        didFinishExistingRuntimeConfiguration = true
        updateConfigurationValidationState()
      }
      status = .failed(message)
    case .settled:
      if let sessionId = serverSession?.id {
        finishInitialHistoryLoading(sessionId: sessionId, outcome: "settled")
      }
    }
  }

  private func holdInitialHistoryLoadingForServer() {
    guard loadsHistoryOnOpen, hasNothingToShow else { return }
    isLoadingInitialHistory = true
  }

  private var hasNothingToShow: Bool {
    if presentsBotConversation { return model?.botLog.isEmpty ?? true }
    return cachedTranscriptModel == nil && settledConversation.isEmpty
  }

  func waitUntilServerReady() async {
    _ = await ObservedState.first { isServerReady ? true : nil }
  }

  public func selectHarness(_ id: String) async {
    guard id != selectedHarnessId else { return }
    clearAutomaticSelection()
    let previousHarnessId = selectedHarnessId
    selectedHarnessId = id
    captureHarnessSelected(harnessId: id, previousHarnessId: previousHarnessId)
    if acceptsNewChatDefaults {
      seedRememberedConfig()
      composerDefaults?.rememberHarnessSelection(
        in: resolvedComposerDefaultsScope,
        harnessId: id
      )
    }
    if var serverSession {
      serverSession.harnessId = id
      self.serverSession = serverSession
    }
    await resolveDraftModelAvailabilityIfNeeded()
    await resolveDraftModelSettingsIfNeeded()
    await reconnect()
  }

  public func selectProject(_ project: Project) async {
    guard project.id != self.project.id else { return }
    let replacesPlaceholder = self.project.isRunTargetPlaceholder
    self.project = project
    sessionCwdOverride = nil
    worktreeName = nil
    if project.isRunTargetPlaceholder {
      wantsNewWorktree = false
    }
    if seedFromCachedServerCapabilities() {
      preparationState = .ready
    }
    if replacesPlaceholder {
      await prepare()
    }
    await reconnect()
  }

  public func retarget(
    to project: Project,
    serverClient client: any CodevisorServerClienting
  ) async {
    guard project.serverId != self.project.serverId else {
      await selectProject(project)
      return
    }
    retargetRevision &+= 1
    let revision = retargetRevision
    let selectionIntent = currentComposerSelectionIntent()
    automaticSelectionIntent = selectionIntent
    automaticSelectionNeedsResolution = selectionIntent != nil
    modelConfigurationResolutionRevision &+= 1
    isResolvingModelConfiguration = false
    harnessCapabilityRequestRevision &+= 1
    isRefreshingHarnessCapabilities = false
    serverClient = client
    draftModelAvailability = nil
    self.project = project
    attachments.reuploadAllAttachments()
    sessionCwdOverride = nil
    worktreeName = nil
    if project.isRunTargetPlaceholder {
      wantsNewWorktree = false
    }
    harnesses = []
    configOptionsByHarness = [:]
    modeStateByHarness = [:]
    supportsGoalsByHarness = [:]
    supportsSteeringByHarness = [:]
    pendingConfiguration.restoreValues([:])
    selectedHarnessId = nil
    if seedFromCachedServerCapabilities() {
      preparationState = .ready
    } else {
      preparationState = .loading
    }
    await prepare()
    guard revision == retargetRevision,
      self.project.serverId == project.serverId,
      self.project.id == project.id
    else { return }
    await reconnect()
  }

  func handOff(to project: Project, serverClient client: any CodevisorServerClienting) {
    retargetRevision &+= 1
    modelConfigurationResolutionRevision &+= 1
    isResolvingModelConfiguration = false
    harnessCapabilityRequestRevision &+= 1
    isRefreshingHarnessCapabilities = false
    serverClient = client
    self.project = project
    attachments.reuploadAllAttachments()
    sessionCwdOverride = nil
    worktreeName = nil
  }

  public func replaceUnreachableClient(with client: any CodevisorServerClienting) {
    let isPlaceholder = (serverClient as? CodevisorServerClient)?.isUnreachablePlaceholder ?? false
    guard serverClient == nil || isPlaceholder else { return }

    serverClient = client
  }

  public func adoptServerClient(_ client: any CodevisorServerClienting, forServer serverId: String) {
    guard project.serverId == serverId else { return }
    serverClient = client
  }

  public func reconnect() async {
    await connectionAttempt.cancelAndWait()
    model = nil
    status = .idle
    await connectIfNeeded()
  }

  public func retry() async {
    status = .idle
    if hasExistingAgentSession {
      if model == nil || model === cachedTranscriptModel {
        didFinishExistingRuntimeConfiguration = false
        didLoadExistingRuntimeConfiguration = false
      }
      didLoadExistingHarnessCapabilities = false
      existingConfigurationError = nil
      updateConfigurationValidationState()
      async let capabilities: Void = prepareExistingSessionCapabilities()
      await connectIfNeeded()
      await capabilities
    } else {
      await prepare()
    }
  }

  func connect(harnessId: String) async throws -> SessionModel {
    guard let serverClient, var serverSession else {
      throw SessionControllerError.serverUnavailable
    }
    return try await connectServerSession(
      harnessId: harnessId,
      serverClient: serverClient,
      session: &serverSession
    )
  }

  private func applyPersistedRuntime(
    _ metadata: ServerSessionRuntimeMetadata, to model: SessionModel, harnessId: String
  ) {
    model.applyRuntimeMetadata(modeState: metadata.modes, configOptions: metadata.configOptions)
    if !metadata.configOptions.isEmpty { configOptionsByHarness[harnessId] = metadata.configOptions }
    if let modes = metadata.modes { modeStateByHarness[harnessId] = modes }
    if let supportsGoals = metadata.supportsGoals { supportsGoalsByHarness[harnessId] = supportsGoals }
    if let supportsSteering = metadata.supportsSteering {
      supportsSteeringByHarness[harnessId] = supportsSteering
    }
  }

  private func connectServerSession(
    harnessId: String,
    serverClient: any CodevisorServerClienting,
    session: inout ChatSession
  ) async throws -> SessionModel {
    let scopedServerId = session.serverId
    if session.harnessId.isEmpty {
      session.harnessId = harnessId
    }
    if !session.hasAgentSession, let resumeAgentSessionId, !resumeAgentSessionId.isEmpty {
      session.agentSessionId = resumeAgentSessionId
    }
    let loadsExistingHistory = session.hasAgentSession || presentsBotConversation
    if loadsExistingHistory { beginInitialHistoryLoading() }
    defer {
      if loadsExistingHistory {
        finishInitialHistoryLoading(sessionId: session.id, outcome: "failed")
      }
    }

    let display = openingDisplay(
      for: session, harnessId: harnessId, serverClient: serverClient, loadsExistingHistory: loadsExistingHistory)
    let model = display.model
    let opened = try await openServerSession(session, serverClient: serverClient, awaiting: display.cachedLoad)
    supersedeCachedTranscriptLoad()
    let showsCachedHistory = display.reusesCachedDisplay || cachedTranscriptModel === model
    session = try opened.response.session.chatSession(serverId: scopedServerId)
    if let data = opened.data { rememberOpenedTranscript(data) }
    self.serverSession = session

    connectedHarnessId = harnessId
    if session.hasAgentSession, let agentSessionId = session.agentSessionId {
      connectedAgentSessionId = agentSessionId
      onAgentSessionCreated?(agentSessionId)
    }

    await loadOpenedHistory(opened.response, into: model, replacingCachedDisplay: showsCachedHistory)
    pendingPlanApproval = model.pendingPlanApproval
    if loadsExistingHistory {
      finishInitialHistoryLoading(sessionId: session.id, outcome: "ready")
    }
    analyticsUsageBaseline = model.usage

    if setupPhases.isEmpty, self.model == nil {
      self.model = model
    }
    adoptOpenedRuntime(opened.response.runtime, of: model, harnessId: harnessId)
    return model
  }

  private struct OpeningDisplay {
    let model: SessionModel
    let reusesCachedDisplay: Bool
    let cachedLoad: Task<Void, Never>?
  }

  private func beginInitialHistoryLoading() {
    isLoadingInitialHistory = true
    initialHistoryLoadStartedAt = initialHistoryLoadStartedAt ?? ProcessInfo.processInfo.systemUptime
  }

  private func openingDisplay(
    for session: ChatSession, harnessId: String, serverClient: any CodevisorServerClienting,
    loadsExistingHistory: Bool
  ) -> OpeningDisplay {
    if let cached = cachedDisplay(reusableWith: serverClient) {
      if loadsExistingHistory, presentsContent(of: cached) {
        finishInitialHistoryLoading(sessionId: session.id, outcome: "cached")
      }
      return OpeningDisplay(model: cached, reusesCachedDisplay: true, cachedLoad: nil)
    }

    let transport = recordingPages(of: ServerSessionTransport(client: serverClient, sessionId: session.id))
    let model = makeServerSessionModel(transport: transport, harnessId: harnessId, sessionId: session.id)
    let cachedLoad = startCachedTranscriptLoad(
      in: model, transport: transport, sessionId: session.id, serverId: session.serverId,
      loadsExistingHistory: loadsExistingHistory)
    return OpeningDisplay(model: model, reusesCachedDisplay: false, cachedLoad: cachedLoad)
  }

  private func openServerSession(
    _ session: ChatSession, serverClient: any CodevisorServerClienting, awaiting cachedLoad: Task<Void, Never>?
  ) async throws -> ServerSessionOpenResult {
    do {
      guard
        let opened = try await serverClient.openSessionReturningData(
          session, project: project, workspaceId: isGuestInHostWorkspace ? nil : hostWorkspaceId,
          transcriptLimit: SessionModel.initialTranscriptPageSize)
      else { throw CodevisorServerClientError.invalidResponse }
      return opened
    } catch {
      await cachedLoad?.value
      throw error
    }
  }

  private func loadOpenedHistory(
    _ opened: ServerSessionOpenResponse, into model: SessionModel, replacingCachedDisplay: Bool
  ) async {
    let transcript = model.transport.historyPage(from: opened.transcript)
    if replacingCachedDisplay {
      await model.loadHistoryReplacingCachedDisplay(preloaded: transcript)
      cachedTranscriptModel = nil
    } else {
      await model.loadHistoryForInitialDisplay(preloaded: transcript)
      retireCachedDisplay()
    }
    if presentsBotConversation { model.presentBotConversation() }
    await model.loadBotConversation(preloaded: opened.conversation)
  }

  private func adoptOpenedRuntime(
    _ runtime: ServerSessionRuntimeMetadata?, of model: SessionModel, harnessId: String
  ) {
    if let runtime { applyPersistedRuntime(runtime, to: model, harnessId: harnessId) }
    didLoadExistingRuntimeConfiguration = true
    didFinishExistingRuntimeConfiguration = true
    updateConfigurationValidationState()

    captureChatCreatedIfNeeded(model: model, harnessId: harnessId)

    if !model.configOptions.isEmpty {
      configOptionsByHarness[harnessId] = model.configOptions
    }
  }
}
