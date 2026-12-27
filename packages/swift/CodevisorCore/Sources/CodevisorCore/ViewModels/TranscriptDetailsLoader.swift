import Foundation
import ACPKit

@MainActor
final class TranscriptDetailsLoader {
  private struct CachedDetails {
    let revision: Int
    let turn: AssistantTurn
  }

  private enum Storage {
    case settled(Int)
    case active
  }

  private struct Location {
    let storage: Storage
    let item: ConversationItem
  }

  weak var model: SessionModel?
  private let transport: ServerSessionTransport
  private var cache: [String: CachedDetails] = [:]
  private var loadTasks: [String: Task<Bool, Never>] = [:]

  init(transport: ServerSessionTransport) {
    self.transport = transport
  }

  func restoreActivity(in page: TranscriptHistoryPage, shown: [ConversationItem], requested: Set<String>) {
    var opened: [UUID: Int] = [:]
    for case let .assistant(message) in shown where message.turn.hasHydratedWorkedDetails {
      opened[message.id] = message.turn.detailRevision
    }
    for case let .assistant(message) in page.conversation {
      guard let itemID = message.turn.deferredDetailItemId else { continue }
      let changed = opened[message.id].map { $0 != message.turn.detailRevision } ?? false
      if message.turn.isGenerating || changed || requested.contains(itemID) {
        loadRecent(itemId: itemID, summary: message)
      }
    }
  }

  func loadDeferred(of message: AssistantMessage) {
    guard !message.turn.hasHydratedWorkedDetails, let itemID = message.turn.deferredDetailItemId else { return }
    loadRecent(itemId: itemID)
  }

  func loadRecent(itemId: String, summary: AssistantMessage? = nil) {
    guard let location = location(of: itemId, in: model), case let .assistant(current) = location.item else { return }
    if summary == nil && current.turn.hasHydratedWorkedDetails { return }
    loadPage(itemId: itemId, before: nil, replacing: current, summary: summary)
  }

  func loadEarlier(itemId: String) {
    guard let location = location(of: itemId, in: model), case let .assistant(current) = location.item,
      let cursor = current.turn.earlierDetailCursor
    else { return }
    loadPage(itemId: itemId, before: cursor, replacing: current, summary: nil)
  }

  private func loadPage(
    itemId: String, before: String?, replacing previous: AssistantMessage, summary: AssistantMessage?
  ) {
    let request: TranscriptSync.Request = before == nil ? .activity(itemId) : .earlier(itemId)
    model?.transcriptSync.start(request) { [weak self, transport] in
      guard let self, self.location(of: itemId, in: self.model) != nil else { return }
      let (details, events) = try await transport.activityPage(itemId: itemId, before: before)
      try Task.checkCancellation()
      guard let model = self.model, let location = self.location(of: itemId, in: model),
        case let .assistant(current) = location.item
      else { return }
      if let before, before != current.turn.earlierDetailCursor { return }
      guard details.revision >= current.turn.detailRevision else { throw CodevisorServerClientError.invalidResponse }
      let overlaps = Self.overlapsLoadedHistory(details, previous: previous.turn)
      var base = current.turn
      if let summary, current == previous, current.turn.hasHydratedWorkedDetails, !overlaps {
        base = summary.turn
      }
      var turn = Self.applying(details, events: events, to: base)
      if before == nil, overlaps {
        turn.earlierDetailCursor = current.turn.earlierDetailCursor
        turn.deferredDetailItemId = turn.earlierDetailCursor == nil ? nil : itemId
      }
      self.publish(turn, id: current.id, itemID: itemId, location: location, model: model)
    }
  }

  private static func overlapsLoadedHistory(
    _ page: ServerTranscriptItemDetails, previous: AssistantTurn
  ) -> Bool {
    guard page.previousBefore != nil, previous.hasHydratedWorkedDetails,
      let start = page.entries.first?.position
    else { return false }
    return previous.entryPositions.values.contains(start)
  }

  nonisolated static func applying(
    _ page: ServerTranscriptItemDetails, events: [ServerSessionStreamEvent], to original: AssistantTurn
  ) -> AssistantTurn {
    var turn = hydratedTurn(original, events: events)
    turn.detailRevision = max(original.detailRevision, page.revision)
    turn.earlierDetailCursor = page.previousBefore
    turn.deferredDetailItemId = page.previousBefore == nil ? nil : page.itemId
    return turn
  }

  func loadTool(_ call: ToolCall) {
    guard let resource = call.detailResource else { return }
    model?.transcriptSync.start(.tool(resource.itemId, resource.entryKey)) { [weak self, transport] in
      guard let self, self.tool(call, stillUses: resource) else { return }
      let full = try await transport.completeTool(call)
      try Task.checkCancellation()
      guard let model = self.model, self.tool(call, stillUses: resource),
        let index = model.conversation.firstIndex(where: { $0.id == UUID(uuidString: resource.itemId) }),
        case var .assistant(message) = model.item(at: index)
      else { return }
      let thinking = message.turn.isThinking
      TranscriptReducer.apply(.toolCall(full), to: &message.turn)
      message.turn.isThinking = thinking
      model.setItem(.assistant(message), at: index)
    }
  }

  private func tool(_ call: ToolCall, stillUses resource: ToolDetailResource) -> Bool {
    guard let id = UUID(uuidString: resource.itemId),
      case let .assistant(message) = model?.conversation.first(where: { $0.id == id })
    else { return false }
    return message.turn.allToolCalls.contains { $0.toolCallId == call.toolCallId && $0.detailResource == resource }
  }

  @discardableResult
  func load(itemId: String) async -> Bool {
    if restoreIfCached(itemId: itemId) { return true }
    return await startLoad(itemId: itemId).value
  }

  func cancelAll() {
    for task in loadTasks.values { task.cancel() }
    loadTasks.removeAll(keepingCapacity: false)
  }

  func restoringCachedDetails(_ item: ConversationItem) -> ConversationItem {
    guard case let .assistant(message) = item,
      let itemId = message.turn.deferredDetailItemId,
      let cached = cache[itemId],
      cached.revision == message.turn.detailRevision
    else { return item }
    return .assistant(AssistantMessage(id: message.id, turn: cached.turn))
  }

  nonisolated static func hydratedTurn(_ original: AssistantTurn, events: [ServerSessionStreamEvent]) -> AssistantTurn {
    var turn = original
    for event in events { apply(event, to: &turn) }
    keepLiveState(of: original, in: &turn)
    markHydrated(&turn, detailRevision: original.detailRevision)
    return turn
  }

  private func startLoad(itemId: String) -> Task<Bool, Never> {
    if let task = loadTasks[itemId] { return task }
    let task = Task { @MainActor [weak self] in
      guard let self, let model = self.model else { return false }
      defer { self.loadTasks.removeValue(forKey: itemId) }
      return await self.fetch(itemId: itemId, into: model)
    }
    loadTasks[itemId] = task
    return task
  }

  private func fetch(itemId: String, into model: SessionModel) async -> Bool {
    do {
      let (details, events) = try await transport.transcriptDetailEvents(itemId: itemId)
      try Task.checkCancellation()
      return hydrate(itemId, with: events, revision: details.revision, in: model)
    } catch {
      return false
    }
  }

  private func hydrate(
    _ itemId: String, with events: [ServerSessionStreamEvent], revision: Int, in model: SessionModel
  ) -> Bool {
    guard let location = location(of: itemId, in: model), case let .assistant(original) = location.item
    else { return false }

    var turn = Self.hydratedTurn(original.turn, events: events)
    turn.detailRevision = max(turn.detailRevision, revision)
    publish(turn, id: original.id, itemID: itemId, location: location, model: model)
    return true
  }

  private func publish(_ turn: AssistantTurn, id: UUID, itemID: String, location: Location, model: SessionModel) {
    if !turn.isGenerating { cache[itemID] = CachedDetails(revision: turn.detailRevision, turn: turn) }
    let item = ConversationItem.assistant(AssistantMessage(id: id, turn: turn))
    install(item, at: location.storage, in: model)
    model.completeBodies(in: [item])
  }

  private func restoreIfCached(itemId: String) -> Bool {
    guard let cached = cache[itemId], cached.turn.earlierDetailCursor == nil else { return false }
    guard let model, let location = location(of: itemId, in: model) else { return true }
    guard case let .assistant(original) = location.item, cached.revision == original.turn.detailRevision
    else { return false }

    install(.assistant(AssistantMessage(id: original.id, turn: cached.turn)), at: location.storage, in: model)
    return true
  }

  private func install(_ item: ConversationItem, at storage: Storage, in model: SessionModel) {
    let item = model.carryingLiveTurnState(item)
    switch storage {
    case let .settled(index): model.settledConversation[index] = item
    case .active: model.activeItem = item
    }
    guard case let .assistant(message) = item else { return }
    model.updateRoutes.recordToolCalls(of: message)
  }

  private func location(of itemId: String, in model: SessionModel?) -> Location? {
    guard let model else { return nil }
    if let index = model.settledConversation.firstIndex(where: { Self.defers($0, to: itemId) }) {
      return Location(storage: .settled(index), item: model.settledConversation[index])
    }
    if let activeItem = model.activeItem, Self.defers(activeItem, to: itemId) {
      return Location(storage: .active, item: activeItem)
    }
    return nil
  }

  private nonisolated static func defers(_ item: ConversationItem, to itemId: String) -> Bool {
    guard case let .assistant(message) = item else { return false }
    return message.turn.deferredDetailItemId == itemId
  }

  private nonisolated static func apply(_ event: ServerSessionStreamEvent, to turn: inout AssistantTurn) {
    switch event {
    case let .update(update):
      TranscriptReducer.apply(update, to: &turn)
    case let .assistantFinalized(markdown, messageId, attachments):
      TranscriptReducer.finalizeAssistant(markdown: markdown, messageId: messageId, attachments: attachments, to: &turn)
    case let .finished(reason, detail, stopKind, retryable, _):
      turn.stopReason = reason
      turn.stopDetail = detail
      turn.stopKind = stopKind
      turn.retryable = retryable
      turn.isGenerating = false
    case let .failed(message, retryable, _, stopKind):
      turn.stopDetail = message
      turn.stopKind = stopKind
      turn.retryable = retryable
      turn.isGenerating = false
    case let .authenticationRequired(message):
      turn.stopDetail = message
      turn.isGenerating = false
    case .assistantItemStarted, .synchronization, .userMessage, .queueUpdated, .retrying, .backgroundTasks,
      .runtimeState, .planApprovalRequired, .updateGate, .autoResume, .modelFallback, .botMessage:
      break
    }
  }

  nonisolated static func keepLiveState(of original: AssistantTurn, in turn: inout AssistantTurn) {
    turn.isGenerating = original.isGenerating
    turn.startedAt = original.startedAt
    turn.endedAt = original.endedAt
    turn.planProposedAt = original.planProposedAt
    turn.planResumedAt = original.planResumedAt
    turn.stopReason = original.stopReason
    turn.stopDetail = original.stopDetail
    turn.stopKind = original.stopKind
    turn.retryable = original.retryable
    turn.planDocument = turn.planDocument ?? original.planDocument
    if turn.attachments.isEmpty { turn.attachments = original.attachments }
  }

  private nonisolated static func markHydrated(_ turn: inout AssistantTurn, detailRevision: Int) {
    turn.deferredDetailItemId = nil
    turn.hasDeferredWorkedDetails = false
    turn.earlierDetailCursor = nil
    turn.detailRevision = detailRevision
    turn.hasHydratedWorkedDetails = true
  }
}
