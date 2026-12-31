import ACPKit
import Foundation
import Testing
@testable import TranscriptKit

@MainActor
@Suite("A live turn's timeline")
struct TranscriptLiveTurnTimelineTests {
  private let prompt = UserMessage(text: "Run the checks")

  @Test("Steps are timeline rows before any live rows are prepared")
  func timelineWithoutPreparedRows() throws {
    let turn = working(entries: [note("Checking."), command("lint")])

    let shown = TranscriptRowSet.resolve(projectedRows: try project(live: turn), activeRows: [])

    #expect(steps(in: shown.rows) == ["note", "wgroup:lint"])
    #expect(shown.rows.dropFirst().allSatisfy { $0.id.messageID == turn.id })
  }

  @Test("A turn that gets its server identity shows its newest steps in the timeline at every point")
  func timelineThroughIdentityAdoption() async throws {
    let local = working(entries: [note("Checking.")])
    let canonical = working(entries: [note("Checking."), command("lint")])
    let beforeAdoption = try project(live: local)
    let afterAdoption = try project(live: canonical)
    let prepared = await prepare(canonical, projectedAs: local.id)

    let adopted = TranscriptRowSet.resolve(projectedRows: beforeAdoption, activeRows: prepared)
    let caughtUp = TranscriptRowSet.resolve(projectedRows: afterAdoption, activeRows: prepared)

    #expect(steps(in: adopted.rows) == ["note", "wgroup:lint"])
    #expect(steps(in: caughtUp.rows) == ["note", "wgroup:lint"])
  }

  @Test("Rows prepared for the previous turn never replace the new turn's steps")
  func rowsOfThePreviousTurnAreIgnored() async throws {
    let previous = working(entries: [note("Checking."), command("lint")])
    let next = working(entries: [command("test")])
    let stale = await prepare(previous, projectedAs: previous.id)

    let shown = TranscriptRowSet.resolve(projectedRows: try project(live: next), activeRows: stale)

    #expect(steps(in: shown.rows) == ["wgroup:test"])
    #expect(shown.rows.dropFirst().allSatisfy { $0.id.messageID == next.id })
  }

  private func working(entries: [TranscriptEntry]) -> AssistantMessage {
    AssistantMessage(
      turn: AssistantTurn(entries: entries, isGenerating: true, textPhases: ["note": .commentary]))
  }

  private func note(_ markdown: String) -> TranscriptEntry { .text(id: "note", markdown: markdown) }

  private func command(_ id: String) -> TranscriptEntry {
    .tool(ToolCall(toolCallId: id, title: "Ran \(id)", kind: .execute, status: .completed))
  }

  private func project(live message: AssistantMessage) throws -> [TranscriptPresentationRow] {
    try TranscriptRowProjectionCache.project(
      TranscriptProjectionInput(
        settledConversation: [.user(prompt)], pendingUserMessage: nil, activeItem: .assistant(message),
        setupPhases: [], waitingBackgroundTaskDescription: nil, waitingHarnessUpdateName: nil,
        isLoadingInitialHistory: false, sessionErrorMessage: nil, status: .idle),
      options: .init(includesConnectingRow: false))
  }

  private func prepare(
    _ message: AssistantMessage, projectedAs projectedID: UUID
  ) async -> [TranscriptPresentationRow] {
    let worker = TranscriptActiveProjectionWorker()
    return await withCheckedContinuation { continuation in
      worker.submit(
        .init(revision: 1, projectedID: projectedID, item: .assistant(message), waitingOnBackgroundTask: nil)
      ) { continuation.resume(returning: $0.rows) }
    }
  }

  private func steps(in rows: [TranscriptPresentationRow]) -> [String] {
    rows.compactMap { row in
      guard row.workedSection?.role == .content else { return nil }
      switch row.content {
      case let .markdownChunk(chunk): return chunk.timeline == nil ? nil : chunk.animationSourceID
      case let .workedLine(line): return line.reference.itemID
      default: return nil
      }
    }
  }
}
