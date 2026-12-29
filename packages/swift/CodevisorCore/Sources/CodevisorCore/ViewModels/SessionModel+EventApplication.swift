import Foundation
import ACPKit

extension SessionModel {
  func apply(_ event: ServerSessionStreamEvent, at stamp: Date? = nil) {
    if case let .synchronization(state) = event {
      applySynchronization(state)
      return
    }
    if liveEventEndsRecovery { connectionRecovery.stop() }
    if isLiveProviderActivity(event) { noteProviderActivity() }

    dispatch(event, at: stamp)
  }

  public func clearModelFallback() {
    modelFallback = nil
  }

  @discardableResult
  func finish(_ stop: SessionTurnStop, chatItemId: UUID? = nil, at stamp: Date? = nil) -> Bool {
    let endedAt = stamp ?? now()
    guard closeSettledTurn(chatItemId, stop, at: endedAt) else {
      if !stop.parksQuestion { pendingQuestion = nil }
      closeActiveTurn(stop, at: endedAt)
      return false
    }
    guard !activeTurnIsGenerating else { return true }

    if !stop.parksQuestion { pendingQuestion = nil }
    return false
  }

  func endTurn() {
    let wasSending = isSending
    isSending = false
    connectionRecovery.stop()
    stalledTurnWatch.stop()
    isTakingLongerThanExpected = false
    if wasSending { onTurnEnded?() }
  }

  func noteProviderActivity() {
    if isTakingLongerThanExpected { isTakingLongerThanExpected = false }
    stalledTurnWatch.restart(for: self)
  }

  func applyTurnQuestionUpdate(_ update: SessionUpdate, questionId: String) {
    guard let owner = questionOwnerIndex(questionId: questionId),
      case .assistant(var message) = item(at: owner)
    else { return }

    TranscriptReducer.apply(update, to: &message.turn)
    setItem(.assistant(message), at: owner)
    transcriptProjectionRevision &+= 1
  }

  func selectMode(_ modeId: String) {
    guard var state = modeState else { return }

    state.currentModeId = modeId
    modeState = state
  }

  private var liveEventEndsRecovery: Bool {
    !isReplayingHistory && connectionRecovery.isRunning && streamSynchronization != .reconnecting
  }

  private func isLiveProviderActivity(_ event: ServerSessionStreamEvent) -> Bool {
    !isReplayingHistory && SessionStalledTurnWatch.isProviderActivity(event)
  }

  private func dispatch(_ event: ServerSessionStreamEvent, at stamp: Date?) {
    switch event {
    case .synchronization, .runtimeState:
      break
    case let .update(update):
      apply(update, at: stamp)
    case let .assistantItemStarted(itemId):
      startAssistantItem(itemId, at: stamp)
    case let .assistantFinalized(markdown, messageId, attachments):
      finalizeAssistant(markdown: markdown, messageId: messageId, attachments: attachments)
    case let .userMessage(id, text, attachments, isEvent, assistantItemId, attribution, sentByAgent, sentAt):
      let remote = RemoteUserMessage(
        id: id, text: text, attachments: attachments, isEvent: isEvent, assistantItemId: assistantItemId,
        attribution: attribution, sentByAgent: sentByAgent, sentAt: sentAt)
      applyUserMessage(remote, at: stamp)
    case let .finished(stopReason, stopDetail, stopKind, retryable, chatItemId):
      let stop = SessionTurnStop.finished(stopReason, detail: stopDetail, kind: stopKind, retryable: retryable)
      finishTurn(stop, chatItemId: chatItemId, at: stamp)
    case let .failed(message, retryable, chatItemId, stopKind):
      errorMessage = message
      finishTurn(.failed(message, kind: stopKind, retryable: retryable), chatItemId: chatItemId, at: stamp)
    case let .authenticationRequired(message):
      requireAuthentication(message)
    case let .retrying(retry):
      showRetry(retry)
    case let .queueUpdated(queue):
      promptQueue.apply(queue)
    case let .updateGate(waiting, harnessName):
      updateGateHarnessName = waiting ? harnessName : nil
    case let .autoResume(pending):
      autoResume = pending
    case let .backgroundTasks(tasks):
      backgroundTasks = tasks
    case let .planApprovalRequired(required):
      requirePlanApproval(required)
    case let .modelFallback(fallback):
      modelFallback = fallback
    case let .botMessage(message):
      upsertBotMessage(message)
    }
  }

  private func startAssistantItem(_ itemId: UUID, at stamp: Date?) {
    ensureAssistantTurn(at: stamp)
    adoptActiveAssistantItemIdentity(itemId)
    markActiveTurnStartedIfNeeded(at: stamp)
  }

  private func finalizeAssistant(markdown: String, messageId: String?, attachments: [Attachment]) {
    ensureAssistantTurn()
    guard case .assistant(var message) = activeItem else { return }

    TranscriptReducer.finalizeAssistant(
      markdown: markdown,
      messageId: messageId,
      attachments: attachments,
      to: &message.turn
    )
    activeItem = .assistant(message)
    appliedUpdateCount += 1
  }

  private func applyUserMessage(_ remote: RemoteUserMessage, at stamp: Date?) {
    appliedUpdateCount += 1
    let wasSteerBubble = takeAbsorbedSteer(remote.id)
    let promotedFromQueue = promptQueue.consumePromotion(id: remote.id) && !wasSteerBubble
    appendRemoteUserIfNeeded(remote, at: stamp)

    if let echoId = remote.echoId { confirmOutgoing(echoId) }
    if promotedFromQueue, !remote.isEvent { onQueuedPromptPromoted?(remote.echoId) }
  }

  private func finishTurn(_ stop: SessionTurnStop, chatItemId: UUID?, at stamp: Date?) {
    let activeTurnContinues = finish(stop, chatItemId: chatItemId, at: stamp)
    if !activeTurnContinues { endTurn() }
  }

  private func requireAuthentication(_ message: String) {
    errorMessage = message
    harnessAuthenticationErrorMessage = message
    finish(.failed(message))
    endTurn()
  }

  private func showRetry(_ retry: RetryStatus) {
    ensureAssistantTurn()
    guard case .assistant(var message) = activeItem else { return }

    message.turn.isGenerating = true
    message.turn.retryStatus = retry
    activeItem = .assistant(message)
    markSending()
  }

  private func requirePlanApproval(_ required: Bool) {
    pendingPlanApproval = required
    onPlanApprovalChanged?(required)
  }

  private func closeSettledTurn(_ chatItemId: UUID?, _ stop: SessionTurnStop, at endedAt: Date) -> Bool {
    guard let chatItemId,
      activeItem?.id != chatItemId,
      let index = settledIndexById[chatItemId],
      case .assistant(var settled) = settledConversation[index]
    else { return false }

    stop.close(&settled.turn, endedAt: endedAt)
    settledConversation[index] = .assistant(settled)
    return true
  }

  private func closeActiveTurn(_ stop: SessionTurnStop, at endedAt: Date) {
    guard case .assistant(var message) = activeItem else { return }

    stop.close(&message.turn, endedAt: endedAt)
    activeItem = .assistant(message)
  }

  private func apply(_ update: SessionUpdate, at stamp: Date?) {
    appliedUpdateCount += 1
    guard !belongsToUnloadedItem(update) else { return }

    if case let .plan(plan) = update { sessionPlan = plan }
    dispatch(update, at: stamp)
  }

  private func dispatch(_ update: SessionUpdate, at stamp: Date?) {
    switch update {
    case let .userMessageChunk(block, _):
      appendRemoteUserIfNeeded(RemoteUserMessage(text: block.textValue ?? ""))
    case let .availableCommandsUpdate(commands):
      availableCommands = commands
    case let .availableSkillsUpdate(skills):
      availableSkills = skills
    case let .currentModeUpdate(modeId):
      selectMode(modeId)
    case let .configOptionUpdate(options):
      applyConfigOptions(options)
    case let .usageUpdate(update):
      usage = usage?.merging(update) ?? update
    case let .goalUpdate(goal):
      self.goal = goal
    case .goalCleared:
      goal = nil
    case let .question(request):
      applyQuestion(request, at: stamp)
    case let .questionResolved(resolution):
      applyQuestionResolution(resolution, at: stamp)
    case let .iosBuild(build):
      if questionOwnerIndex(questionId: build.interactionId) == nil { ensureAssistantTurn() }
      applyTurnQuestionUpdate(update, questionId: build.interactionId)
    case let .pluginSetup(setup):
      applyPluginSetup(setup)
    default:
      applyTranscriptUpdate(update, at: stamp)
    }
  }

  private func belongsToUnloadedItem(_ update: SessionUpdate) -> Bool {
    guard let owner = SessionUpdateRoutes.persistedOwner(of: update) else { return false }
    return itemIndex(of: owner) == nil
  }

  private func applyConfigOptions(_ options: [SessionConfigOption]) {
    guard isReplayingHistory else {
      configuration.adoptLive(options)
      return
    }

    for option in options {
      historicalConfigSelections[option.id] = option.currentValue
    }
  }

  private func applyQuestion(_ request: QuestionRequest, at stamp: Date?) {
    pendingQuestion = request
    guard Self.asksInTurn(request.questions) else { return }

    if questionOwnerIndex(questionId: request.questionId) == nil { ensureAssistantTurn() }
    applyTurnQuestionUpdate(.question(request), questionId: request.questionId)
    closeActiveSection(at: stamp)
    settleActiveItem()
  }

  private func applyQuestionResolution(_ resolution: QuestionResolution, at stamp: Date?) {
    if pendingQuestion?.questionId == resolution.questionId { pendingQuestion = nil }
    markActivePlanResumedIfNeeded(at: stamp)

    if Self.asksInTurn(resolution.questions) {
      resolveTurnQuestion(resolution, at: stamp)
    } else if resolution.outcome == .answered {
      applyAnswer(resolution)
    }
  }

  private func applyPluginSetup(_ setup: PluginSetupUpdate) {
    let isShown = (0..<itemCount).contains { asksQuestion(setup.setupId, at: $0) }
    guard isShown || setup.state == .pending else { return }

    if questionOwnerIndex(questionId: setup.setupId) == nil { ensureAssistantTurn() }
    applyTurnQuestionUpdate(.pluginSetup(setup), questionId: setup.setupId)
  }

  private func resolveTurnQuestion(_ resolution: QuestionResolution, at stamp: Date?) {
    applyTurnQuestionUpdate(.questionResolved(resolution), questionId: resolution.questionId)
    guard let continuation = resolution.assistantItemId.flatMap(UUID.init(uuidString:)),
      itemIndex(of: continuation) == nil
    else { return }

    startAssistantItem(continuation, at: stamp)
  }

  private func applyAnswer(_ resolution: QuestionResolution) {
    let update = SessionUpdate.questionResolved(resolution)
    ensureAssistantTurn()
    guard case .assistant(var message) = activeItem else { return }

    TranscriptReducer.apply(update, to: &message.turn)
    activeItem = .assistant(message)
    updateRoutes.record(update, owner: message.id, conversation: conversation)
  }

  private func applyTranscriptUpdate(_ update: SessionUpdate, at stamp: Date?) {
    if case .agentThoughtChunk(_, _, nil) = update, pendingQuestionSectionIndex != nil { return }
    if appliedToOwningItem(update) { return }

    applyToGeneratingTurn(update, at: stamp)
  }

  private func appliedToOwningItem(_ update: SessionUpdate) -> Bool {
    guard let index = owningItemIndex(for: update),
      case .assistant(var message) = item(at: index),
      !isGeneratingTail(message, at: index)
    else { return false }

    TranscriptReducer.apply(update, to: &message.turn)
    setItem(.assistant(message), at: index)
    updateRoutes.record(update, owner: message.id, conversation: conversation)
    transcriptDetails.loadDeferred(of: message)
    return true
  }

  private func applyToGeneratingTurn(_ update: SessionUpdate, at stamp: Date?) {
    ensureAssistantTurn()
    guard case .assistant(var message) = activeItem else { return }

    message.turn.isGenerating = true
    if message.turn.retryStatus != nil { message.turn.retryStatus = nil }
    markSending()
    apply(update, stampingPlanProposalIn: &message.turn, at: stamp)
    activeItem = .assistant(message)
    updateRoutes.record(update, owner: message.id, conversation: conversation)
  }

  private func apply(_ update: SessionUpdate, stampingPlanProposalIn turn: inout AssistantTurn, at stamp: Date?) {
    let planRevision = turn.planRevision
    let planDocument = turn.planDocument
    TranscriptReducer.apply(update, to: &turn)
    guard case .planDocument = update,
      Self.planChanged(turn, revision: planRevision, document: planDocument)
    else { return }

    turn.planProposedAt = stamp ?? now()
    turn.planResumedAt = nil
  }

  private func isGeneratingTail(_ message: AssistantMessage, at index: Int) -> Bool {
    index == itemCount - 1 && message.turn.isGenerating
  }

  private func owningItemIndex(for update: SessionUpdate) -> Int? {
    if let ownerId = updateRoutes.owner(of: update) { return itemIndex(of: ownerId) }
    return pendingQuestionSectionIndex
  }

  private var pendingQuestionSectionIndex: Int? {
    guard case let .assistant(message) = activeItem ?? settledConversation.last else { return nil }
    guard
      message.turn.interactions.items.contains(where: \.isPending)
        || message.turn.setupRequests.contains(where: { $0.state == .pending })
    else { return nil }

    return itemCount - 1
  }

  private func itemIndex(of ownerId: UUID) -> Int? {
    if activeItem?.id == ownerId { return settledConversation.count }
    return settledIndexById[ownerId]
  }

  private func appendRemoteUserIfNeeded(_ remote: RemoteUserMessage, at stamp: Date? = nil) {
    guard remote.hasContent else { return }

    switch remote.match(in: settledConversation, pendingOptimisticIds: pendingOptimisticUserMessageIDs) {
    case let .echo(index, echoId):
      mergeRemoteEcho(remote, at: index)
      if pendingOptimisticUserMessageIDs.remove(echoId) != nil { confirmTurnStart(at: stamp) }
    case let .optimistic(index, user):
      confirmOptimisticUser(user, at: index, from: remote)
      confirmTurnStart(at: stamp)
    case nil:
      appendRemoteUser(remote, at: stamp)
    }
  }

  private func mergeRemoteEcho(_ remote: RemoteUserMessage, at index: Int) {
    guard case let .user(user) = settledConversation[index] else { return }

    let merged = ConversationItem.user(remote.mergingEcho(into: user))
    guard merged != settledConversation[index] else { return }

    settledConversation[index] = merged
  }

  private func confirmOptimisticUser(_ user: UserMessage, at index: Int, from remote: RemoteUserMessage) {
    if let filled = remote.fillingAttachments(of: user) { settledConversation[index] = .user(filled) }
    pendingOptimisticUserMessageIDs.remove(user.id)
  }

  private func confirmTurnStart(at stamp: Date?) {
    guard let stamp, case .assistant(var message) = activeItem, message.turn.isGenerating else { return }
    message.turn.startedAt = stamp
    activeItem = .assistant(message)
  }

  private func appendRemoteUser(_ remote: RemoteUserMessage, at stamp: Date?) {
    closeActiveSection(at: stamp)
    settleActiveItem()
    appendSettled(.user(remote.userMessage))
    startActiveBubble(at: stamp)
    if let assistantItemId = remote.assistantItemId { adoptActiveAssistantItemIdentity(assistantItemId) }
    markSending()
  }

  private func closeActiveSection(at stamp: Date?) {
    guard case var .assistant(message) = activeItem, message.turn.isGenerating else { return }

    message.turn.isGenerating = false
    message.turn.isThinking = false
    message.turn.retryStatus = nil
    message.turn.endedAt = stamp ?? now()
    activeItem = .assistant(message)
  }

  private func questionOwnerIndex(questionId: String) -> Int? {
    let indices = (0..<itemCount).reversed()
    return indices.first { asksQuestion(questionId, at: $0) } ?? indices.first { isAssistantItem(at: $0) }
  }

  private func asksQuestion(_ questionId: String, at index: Int) -> Bool {
    guard case let .assistant(message) = item(at: index) else { return false }
    return message.turn.setupRequests.contains { $0.id == questionId }
      || message.turn.interactions.contains(id: questionId)
  }

  private func isAssistantItem(at index: Int) -> Bool {
    guard case .assistant = item(at: index) else { return false }
    return true
  }

  private var activeTurnIsGenerating: Bool {
    guard case let .assistant(message) = activeItem else { return false }
    return message.turn.isGenerating
  }

  private func ensureAssistantTurn(at stamp: Date? = nil) {
    pendingOptimisticUserMessageIDs.removeAll()
    guard !activeTurnIsGenerating else { return }

    settleActiveItem()
    startActiveBubble(at: stamp)
    markSending()
  }

  private func markSending() {
    if !isSending { isSending = true }
  }

  private func markActivePlanResumedIfNeeded(at stamp: Date?) {
    guard case .assistant(var message) = activeItem, Self.awaitsPlanResume(message.turn) else { return }

    message.turn.planResumedAt = stamp ?? now()
    activeItem = .assistant(message)
  }

  func markActiveTurnStartedIfNeeded(at stamp: Date? = nil) {
    guard unacceptedTurnPromptID == nil, case .assistant(var message) = activeItem,
      message.turn.startedAt == nil
    else { return }

    message.turn.startedAt = stamp ?? now()
    activeItem = .assistant(message)
  }

  nonisolated static func asksInTurn(_ questions: [QuestionSpec]) -> Bool {
    TranscriptSetupRequest.kind(of: questions) != nil || TranscriptQuestion.asksInTranscript(questions)
  }

  private nonisolated static func planChanged(_ turn: AssistantTurn, revision: Int, document: String?) -> Bool {
    turn.planRevision != revision || turn.planDocument != document
  }

  private nonisolated static func awaitsPlanResume(_ turn: AssistantTurn) -> Bool {
    turn.isGenerating && turn.planProposedAt != nil && turn.planResumedAt == nil
  }
}
