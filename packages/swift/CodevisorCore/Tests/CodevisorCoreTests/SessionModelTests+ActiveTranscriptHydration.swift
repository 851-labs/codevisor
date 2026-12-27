import Foundation
import CodevisorTestSupport
import Testing
import ACPKit

@testable import CodevisorCore

extension SessionModelTests {
  @Test("Reopening an active chat restores its latest work automatically without blocking live updates")
  func activeTurnHydrationPreservesSnapshotBoundary() async {
    let sessionId = UUID()
    let assistantId = UUID()
    let client = FakeSessionServerClient(sessionId: sessionId)
    var item = transcriptStateItem(id: assistantId, sessionId: sessionId, hasDetails: true, generating: true)
    item.turnId = "remote-turn"
    item.startedAt = "2026-08-31T00:00:00.000Z"
    item.revision = 2
    client.initialTranscriptPage = ServerTranscriptPage(items: [item], hasMore: false, eventCursor: 2)
    client.transcriptDetailsByItem[assistantId.uuidString] = previousActivity(assistantId)
    let (detailGate, releaseDetails) = AsyncStream.makeStream(of: Void.self)
    client.holdTranscriptDetails(until: detailGate)
    let model = SessionModel(
      serverTransport: ServerSessionTransport(client: client, sessionId: sessionId),
      sessionId: sessionId.uuidString
    )

    defer { model.shutdown(); releaseDetails.finish() }
    await model.loadHistoryForInitialDisplay()
    await client.transcriptDetailRequests.wait()
    #expect(client.transcriptDetailCursors == ["latest"])
    await client.eventReads.wait()
    client.emit(liveTool(sessionId))
    await client.eventReads.wait(for: 2)
    await awaitObserved {
      guard case let .assistant(message) = model.activeItem else { return false }
      return message.turn.toolCalls.contains { $0.toolCallId == "tool-after-open" }
    }
    guard let active = model.activeItem, case let .assistant(compactMessage) = active else {
      Issue.record("expected compact active assistant")
      return
    }
    #expect(compactMessage.turn.isGenerating)
    let rows = TranscriptActiveRowProjection.rows(for: active)
    #expect(rows.contains { $0.workedSection?.role == .content })

    releaseDetails.yield()
    releaseDetails.finish()
    await awaitObserved { !model.transcriptSync.isBusy }

    guard case let .assistant(hydratedMessage) = model.activeItem else {
      Issue.record("expected hydrated active assistant")
      return
    }
    #expect(hydratedMessage.turn.hasHydratedWorkedDetails)
    #expect(hydratedMessage.turn.isGenerating)
    #expect(hydratedMessage.turn.startedAt == compactMessage.turn.startedAt)
    #expect(Set(hydratedMessage.turn.toolCalls.map(\.toolCallId)) == ["tool-before-open", "tool-after-open"])
    #expect(client.transcriptDetailRequestCount == 1)
    #expect(!hydratedMessage.turn.isThinking)
  }

  private func previousActivity(_ assistantId: UUID) -> ServerTranscriptItemDetails {
    ServerTranscriptItemDetails(
      itemId: assistantId.uuidString, revision: 2, eventCursor: 2,
      entries: [
        ServerTranscriptEntry(
          key: "tool:tool-before-open", position: 2, revision: 2,
          payload: .object([
            "sessionUpdate": .string("tool_call"), "toolCallId": .string("tool-before-open"),
            "title": .string("Read existing state"), "isSnapshot": .bool(true), "stateRevision": .number(2),
          ]))
      ])
  }

  private func liveTool(_ sessionId: UUID) -> ServerEventEnvelope {
    ServerEventEnvelope(
      id: 3,
      subjectRevision: 3,
      serverId: "local",
      kind: "session.output",
      subjectId: sessionId.uuidString,
      createdAt: "2026-08-31T00:00:03.000Z",
      payload: .object([
        "sessionUpdate": .string("tool_call"),
        "toolCallId": .string("tool-after-open"),
        "title": .string("Inspect live state"),
        "stateRevision": .number(3),
      ])
    )
  }
}
