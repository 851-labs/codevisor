import Foundation
import ACPKit

@MainActor
struct SessionHistoryFetch {
  let transport: ServerSessionTransport

  func firstPage(preloaded: TranscriptHistoryPage?) async throws -> TranscriptHistoryPage {
    if let preloaded { return preloaded }
    return try await transport.transcriptPage(limit: SessionModel.initialTranscriptPageSize)
  }

  func preservingContent(
    in incoming: TranscriptHistoryPage, shown: [ConversationItem]
  ) -> TranscriptHistoryPage {
    guard !shown.isEmpty else { return incoming }
    var page = incoming
    let previous = Dictionary(shown.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
    page.conversation = incoming.conversation.map { item in
      guard let old = previous[item.id] else { return item }
      switch (old, item) {
      case let (.user(saved), .user(prompt)):
        guard let field = prompt.textResource?.fields.first, saved.textResource == nil,
          saved.text.utf16.count * 2 == field.sizeBytes, saved.text.hasPrefix(prompt.text)
        else { return item }
        var merged = prompt
        merged.text = saved.text
        merged.textResource = nil
        return .user(merged)
      case let (.assistant(saved), .assistant(summary)):
        guard let itemID = summary.turn.deferredDetailItemId,
          saved.turn.hasHydratedWorkedDetails
            || (summary.turn.isGenerating && saved.turn.isGenerating && !saved.turn.entries.isEmpty)
        else { return item }
        if !summary.turn.isGenerating, !saved.turn.isGenerating,
          saved.turn.detailRevision == summary.turn.detailRevision
        {
          return old
        }
        var turn = saved.turn
        if !summary.turn.isGenerating { Self.restoreAnswer(from: summary.turn, in: &turn) }
        TranscriptDetailsLoader.keepLiveState(of: summary.turn, in: &turn)
        turn.deferredDetailItemId = itemID
        turn.hasDeferredWorkedDetails = false
        turn.hasHydratedWorkedDetails = true
        turn.detailRevision = summary.turn.detailRevision
        return .assistant(AssistantMessage(id: summary.id, turn: turn))
      default: return item
      }
    }
    return page
  }

  private static func restoreAnswer(from summary: AssistantTurn, in turn: inout AssistantTurn) {
    turn.isThinking = false
    guard let answer = summary.finalText, case let .text(id, _) = answer else { return }
    if let index = turn.entries.firstIndex(where: { $0.id == answer.id }) {
      turn.entries[index] = answer
    } else {
      turn.entries.append(answer)
    }
    turn.textStates[":\(id)"] = summary.textStates[":\(id)"]
    turn.textPhases[id] = summary.textPhases[id]
    turn.entryPositions[answer.id] = summary.entryPositions[answer.id]
  }
}
