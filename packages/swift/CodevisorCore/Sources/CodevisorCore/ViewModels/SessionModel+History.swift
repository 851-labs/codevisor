import Foundation
import ACPKit

enum SessionHistoryLoadOutcome {
  case loaded
  case cancelled
  case failed(message: String, retryable: Bool)

  @MainActor static func failure(for error: any Error) -> SessionHistoryLoadOutcome {
    if isTaskCancellation(error) { return .cancelled }
    let retryable: Bool
    if let serverError = error as? CodevisorServerClientError {
      switch serverError {
      case let .httpStatus(status, _):
        retryable = status == 408 || status == 425 || status == 429 || status >= 500
      case .invalidURL, .invalidResponse, .invalidDate, .invalidUUID:
        retryable = false
      }
    } else {
      retryable = true
    }
    return .failed(message: serverErrorMessage(error), retryable: retryable)
  }
}

extension SessionModel {
  public func transcriptBodyPage(
    resource: ToolDetailResource, field: String, position: Int
  ) async throws -> ServerTranscriptBodyPage {
    try await transport.transcriptBodyPage(resource: resource, field: field, position: position)
  }

  func completeBodies(in items: [ConversationItem], before: String? = nil) {
    for item in items where item.hasIncompleteContent {
      let id = item.id
      transcriptSync.start(.body(id)) { [weak self] in
        try await self?.completeBody(id, before: before)
      }
    }
  }

  private func completeBody(_ id: UUID, before: String?) async throws {
    guard let original = conversation.first(where: { $0.id == id }), original.hasIncompleteContent else { return }
    let resolved = try await transport.completeHistoryItem(
      original, before: before, limit: Self.olderTranscriptPageSize)
    try Task.checkCancellation()
    guard let index = conversation.firstIndex(where: { $0.id == id }) else { return }
    let current = item(at: index)
    if current == original {
      setItem(resolved, at: index)
    } else if case var .assistant(message) = current, case let .assistant(before) = original,
      case let .assistant(after) = resolved
    {
      message.turn.mergeCompletedBodies(from: after.turn, replacing: before.turn)
      setItem(.assistant(message), at: index)
    }
    if item(at: index)?.hasIncompleteContent == true { throw TranscriptBodyChanged() }
  }

  func loadHistoryForInitialDisplay(preloaded: TranscriptHistoryPage? = nil) async {
    surfaceHistoryLoadFailure(
      await loadHistoryOnce(preloaded: preloaded, defersPromptQueue: true)
    )
  }

  func loadHistoryReplacingCachedDisplay(preloaded: TranscriptHistoryPage?) async {
    surfaceHistoryLoadFailure(
      await loadHistoryOnce(preloaded: preloaded, defersPromptQueue: true, preservingContent: true)
    )
  }

  func loadHistoryForConnectionRecovery() async -> SessionHistoryLoadOutcome {
    await loadHistoryOnce(preloaded: nil, defersPromptQueue: false, preservingContent: true)
  }

  func appliedStateIsCurrent(through cursor: Int) -> Bool {
    guard let applied = serverEventCursor,
      applied < ServerSessionTransport.liveOnlyEventCursor,
      hasActiveItem || !settledConversation.isEmpty
    else { return false }
    return applied > cursor
  }

  private func surfaceHistoryLoadFailure(_ outcome: SessionHistoryLoadOutcome) {
    guard case let .failed(message, _) = outcome else { return }
    errorMessage = message
  }

  @discardableResult
  public func loadOlderHistory() async -> Int {
    guard historyPaging.canLoadOlderPage else { return 0 }
    historyPaging.isLoadingOlderPage = true
    defer { historyPaging.isLoadingOlderPage = false }
    do {
      while historyPaging.hasOlderPages, let cursor = historyPaging.olderPageCursor {
        let anchor = conversation.first?.id
        let page = try await olderHistoryPage(before: cursor)
        try Task.checkCancellation()
        guard historyPaging.olderPageCursor == cursor, conversation.first?.id == anchor else { continue }
        let existing = Set(conversation.map(\.id))
        let unique = page.conversation
          .map(transcriptDetails.restoringCachedDetails)
          .filter {
            $0.hasRenderableTranscriptContent && !existing.contains($0.id)
          }
        settledConversation.insert(contentsOf: unique, at: 0)
        rebuildSettledIndex()
        completeBodies(in: unique, before: cursor)
        historyPaging.adopt(page)
        return unique.count
      }
      return 0
    } catch {
      if !isTaskCancellation(error) {
        errorMessage = serverErrorMessage(error)
      }
      return 0
    }
  }

  private func olderHistoryPage(before cursor: String) async throws -> TranscriptHistoryPage {
    while true {
      do {
        return try await transport.transcriptPage(before: cursor, limit: Self.olderTranscriptPageSize)
      } catch  where ServerConnectionLoss.isConnectionLoss(error) {
        let reconnected = await transport.waitUntilConnected()
        try Task.checkCancellation()
        guard reconnected else { throw error }
      }
    }
  }
}

private struct TranscriptBodyChanged: Error {}

extension AssistantTurn {
  fileprivate mutating func mergeCompletedBodies(from resolved: AssistantTurn, replacing original: AssistantTurn) {
    if planResource != nil, planResource == original.planResource, planRevision == original.planRevision {
      planDocument = resolved.planDocument
      planResource = resolved.planResource
    }
    for entry in resolved.entries {
      guard case let .text(id, _) = entry else { continue }
      let key = ":\(id)"
      guard textStates[key]?.resource != nil, textStates[key] == original.textStates[key],
        let index = entries.firstIndex(where: { $0.id == entry.id })
      else { continue }
      entries[index] = entry
      textStates[key] = resolved.textStates[key]
    }
  }
}
