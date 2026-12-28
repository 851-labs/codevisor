import Foundation

extension SessionController {
  func makeServerSessionModel(
    transport: ServerSessionTransport, harnessId: String, sessionId: UUID
  ) -> SessionModel {
    let model = SessionModel(
      serverTransport: transport,
      sessionId: sessionId.uuidString,
      modeState: modeStateByHarness[harnessId],
      configOptions: []
    )
    if presentsBotConversation { model.presentBotConversation() }
    model.onTurnEnded = { [weak self, weak model] in
      self?.liveTurnEndRevision &+= 1
      if let model {
        self?.captureTurnEnded(model)
        self?.refreshCachedTranscript(of: model)
      }
      self?.noteTurnEndedForPlanApproval()
      self?.onTurnEnded?()
    }
    model.onPromptAccepted = { [weak self, weak model] acceptance in
      self?.configurationAdjustmentMessage = nil
      self?.captureMessageSent(model: model, acceptance: acceptance)
    }
    model.onLocalUserMessageAppended = { [weak self] messageID in
      guard let self, sends.route(of: messageID)?.landsInPromptQueue == true else { return }
      requestUserSendAnimation(for: messageID)
    }
    model.onPromptNotSteered = { [weak self] messageID in
      self?.cancelUserSendAnimation(for: messageID)
    }
    model.onQueuedPromptPromoted = { [weak self] messageID in
      guard let self, let messageID else { return }
      if hasVisibleTranscript { onQueuedPromptWillFly?(messageID) }
      requestUserSendAnimation(for: messageID)
    }
    model.onPlanApprovalChanged = { [weak self] required in
      self?.pendingPlanApproval = required
    }
    model.onBotConversationUpdate = { [weak self] update in
      self?.cacheRecorder?.record(update)
    }
    return model
  }

  func startCachedTranscriptLoad(
    in model: SessionModel, transport: ServerSessionTransport, sessionId: UUID, serverId: String,
    loadsExistingHistory: Bool
  ) -> Task<Void, Never>? {
    guard setupPhases.isEmpty, self.model == nil, let recorder = cacheRecorder else { return nil }
    transcriptCacheLoadGeneration &+= 1
    let generation = transcriptCacheLoadGeneration
    return Task { [weak self] in
      let page = await recorder.cachedPage(through: transport)
      let botConversation = await recorder.cachedBotConversation()
      guard let self, page != nil || botConversation != nil, transcriptCacheLoadGeneration == generation,
        setupPhases.isEmpty, self.model == nil
      else { return }
      if presentsBotConversation { model.presentBotConversation() }
      if let page { model.showCachedHistory(page) }
      if let botConversation { model.showCachedBotConversation(botConversation) }
      self.model = model
      cachedTranscriptModel = model
      if loadsExistingHistory, presentsContent(of: model) {
        finishInitialHistoryLoading(sessionId: sessionId, outcome: "cached")
      }
    }
  }

  func presentsContent(of cached: SessionModel) -> Bool {
    !presentsBotConversation || !cached.botLog.isEmpty
  }

  func showCachedTranscript() {
    guard model == nil, !isConnecting, let serverClient, let serverSession else { return }

    let transport = recordingPages(of: ServerSessionTransport(client: serverClient, sessionId: serverSession.id))
    let model = makeServerSessionModel(
      transport: transport, harnessId: serverSession.harnessId, sessionId: serverSession.id)
    _ = startCachedTranscriptLoad(
      in: model, transport: transport, sessionId: serverSession.id, serverId: serverSession.serverId,
      loadsExistingHistory: loadsHistoryOnOpen)
  }

  var loadsHistoryOnOpen: Bool {
    hasExistingAgentSession || presentsBotConversation
  }

  public var showsCachedTranscript: Bool {
    model != nil && model === cachedTranscriptModel
  }

  public enum TranscriptSyncStatus { case offline, reconnecting, syncing }

  private var offlineMachineName: String? {
    guard presentedThread == nil, transcriptSandboxPower == nil else { return nil }
    return machines?.offlineMachineName(for: project.serverId)
  }

  public var offlineEmptyState: String? {
    guard !hasTranscriptToShow else { return nil }
    return offlineMachineName
  }

  public var transcriptSyncStatus: TranscriptSyncStatus? {
    guard presentedThread == nil, transcriptSandboxPower == nil, !isAwaitingInitialHistory else { return nil }
    if offlineMachineName != nil { return hasTranscriptToShow ? .offline : nil }
    if isReconnectingCachedTranscript || model?.streamSynchronization == .reconnecting { return .reconnecting }
    if model?.streamSynchronization == .catchingUp || model?.transcriptSync.isBusy == true { return .syncing }
    return nil
  }

  public var isReconnectingCachedTranscript: Bool {
    guard showsCachedTranscript, presentedThread == nil, transcriptSandboxPower == nil else { return false }
    guard !isAwaitingInitialHistory else { return false }
    switch status {
    case .connecting: return true
    case .idle: return !isServerReady
    case .failed: return false
    }
  }

  func preserveTranscriptForReconnect() {
    guard let model, !showsCachedTranscript else { return }
    model.shutdown()
    guard loadsHistoryOnOpen, serverSession?.serverId == project.serverId else {
      self.model = nil
      return
    }
    cachedTranscriptModel = model
  }

  func cachedDisplay(reusableWith client: any CodevisorServerClienting) -> SessionModel? {
    guard let cached = cachedTranscriptModel, cached === model else { return nil }
    guard cached.transport.uses(client) else { return nil }

    return cached
  }

  var cacheRecorder: SessionCacheRecorder? {
    guard let clientCache, let serverSession else { return nil }

    return SessionCacheRecorder(cache: clientCache, machineId: serverSession.serverId, chatId: serverSession.id)
  }

  func rememberOpenedTranscript(_ data: Data) {
    cacheRecorder?.recordOpened(data)
  }

  func recordingPages(of transport: ServerSessionTransport) -> ServerSessionTransport {
    cacheRecorder?.recordingPages(of: transport) ?? transport
  }

  func recordQueuedSends() {
    cacheRecorder?.recordQueuedSends(sends.unsent)
  }

  func transcriptDidDisappear() {
    guard let model else { return }
    model.viewDidDisappear()
    if !model.isViewVisible, model.isSending, !showsCachedTranscript { refreshCachedTranscript(of: model) }
  }

  func refreshCachedTranscript(of model: SessionModel) {
    guard let recorder = cacheRecorder else { return }

    Task { [weak model] in
      guard let transport = model?.transport else { return }
      guard let page = try? await transport.transcriptPage(limit: SessionModel.initialTranscriptPageSize) else {
        return
      }
      if case let .assistant(message) = page.conversation.last, message.turn.isGenerating,
        let itemID = message.turn.deferredDetailItemId
      {
        _ = try? await transport.activityPage(itemId: itemID)
      }
      guard let model else { return }
      recorder.audit(model)
    }
  }

  func supersedeCachedTranscriptLoad() {
    transcriptCacheLoadGeneration &+= 1
  }
}
