import CodevisorProtocol
import Foundation

public enum TranscriptActiveRowProjection {
  public static func rows(
    for item: ConversationItem,
    projectedID: UUID? = nil,
    waitingOnBackgroundTask: String? = nil
  ) -> [TranscriptPresentationRow] {
    let turn = TranscriptLiveTurn(projectedID: projectedID ?? item.id, itemID: item.id)
    return TranscriptAssistantRowProjection.activeRows(
      for: item,
      waitingOnBackgroundTask: waitingOnBackgroundTask
    ).map { $0.belonging(to: turn) }
  }
}

extension TranscriptAssistantRowProjection {
  static func activeRows(
    for item: ConversationItem,
    waitingOnBackgroundTask: String?
  ) -> [TranscriptPresentationRow] {
    var rows: [TranscriptPresentationRow] = []
    guard case let .assistant(message) = item else {
      appendSettled(item, waitingOnBackgroundTask: waitingOnBackgroundTask, to: &rows)
      return rows
    }

    let lifecycle: TranscriptBlockLifecycle =
      message.turn.isGenerating ? .receiving : .settled
    appendAssistantBlocks(
      message,
      waitingOnBackgroundTask: waitingOnBackgroundTask,
      lifecycle: lifecycle,
      to: &rows
    )
    let hasLiveWorkedHeader = rows.contains { row in
      guard case .header? = row.workedSection?.role, let kind = row.workedSection?.identity.kind
      else { return false }
      return message.turn.workedSectionTicks(kind)
    }
    if !hasLiveWorkedHeader {
      appendActivityIfNeeded(message, lifecycle: lifecycle, to: &rows)
    }
    appendStopDetailEpilogueIfNeeded(
      message,
      waitingOnBackgroundTask: waitingOnBackgroundTask,
      lifecycle: lifecycle,
      to: &rows
    )
    if rows.isEmpty {
      appendChrome(
        message,
        slice: .epilogue,
        waitingOnBackgroundTask: waitingOnBackgroundTask,
        lifecycle: lifecycle,
        to: &rows
      )
    }
    return rows
  }
}
