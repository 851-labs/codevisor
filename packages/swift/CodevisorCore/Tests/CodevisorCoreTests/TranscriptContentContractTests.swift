import ACPKit
import CodevisorTestSupport
import Foundation
import Testing
@testable import CodevisorCore
@testable import CodevisorClient

@MainActor
struct TranscriptContentContractTests {
  @Test func workedDetailsInstallOnceAfterEveryStoragePageArrives() async {
    let sessionID = UUID()
    let itemID = UUID().uuidString
    let client = FakeSessionServerClient(sessionId: sessionID)
    client.initialTranscriptPage = ServerTranscriptPage(
      items: [
        transcriptStateItem(id: UUID(uuidString: itemID)!, sessionId: sessionID, text: "Answer", hasDetails: true)
      ],
      hasMore: false, eventCursor: 200)
    let waiting = TestSignal()
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    client.transcriptDetailHandler = { _, after in
      let start = after.flatMap(Int.init) ?? 0
      if start == 32 {
        waiting.signal()
        for await _ in gate { break }
      }
      let end = min(start + 32, 130)
      return ServerTranscriptItemDetails(
        itemId: itemID, revision: 200, eventCursor: 200,
        entries: (start..<end).map { index in
          ServerTranscriptEntry(
            key: "tool:\(index)", position: index, revision: index + 1,
            payload: .object([
              "sessionUpdate": .string("tool_call"), "toolCallId": .string("tool-\(index)"),
              "title": .string("Read \(index)"), "status": .string("completed"),
              "isSnapshot": .bool(true), "statePosition": .number(Double(index)),
              "stateRevision": .number(Double(index + 1)),
            ]))
        }, nextAfter: end < 130 ? String(end) : nil)
    }
    let model = SessionModel(
      serverTransport: .init(client: client, sessionId: sessionID), sessionId: sessionID.uuidString)
    defer { model.shutdown(); release.finish() }
    await model.loadHistoryForInitialDisplay()
    let before = model.conversation
    let loading = Task { await model.transcriptDetails.load(itemId: itemID) }
    await waiting.wait()
    #expect(model.conversation == before)
    release.finish()
    #expect(await loading.value)
    guard case let .assistant(message) = model.conversation.first else { Issue.record("Missing turn"); return }
    #expect(message.id.uuidString == itemID)
    #expect(message.turn.toolCalls.map(\.toolCallId) == (0..<130).map { "tool-\($0)" })
    #expect(!message.turn.hasDeferredWorkedDetails)
    #expect(message.turn.hasHydratedWorkedDetails)
    #expect(client.transcriptDetailCursors == [nil, "32", "64", "96", "128"])
    #expect(await model.transcriptDetails.load(itemId: itemID))
    #expect(client.transcriptDetailRequestCount == 5)
  }

  @Test func openingOtherTurnsNeverEvictsAlreadyLoadedWork() async {
    let sessionID = UUID()
    let ids = (0..<12).map { _ in UUID().uuidString }
    let client = FakeSessionServerClient(sessionId: sessionID)
    client.initialTranscriptPage = ServerTranscriptPage(
      items: ids.map {
        transcriptStateItem(id: UUID(uuidString: $0)!, sessionId: sessionID, text: "Answer", hasDetails: true)
      },
      hasMore: false, eventCursor: 1)
    client.transcriptDetailHandler = { itemID, _ in
      ServerTranscriptItemDetails(
        itemId: itemID, revision: 1, eventCursor: 1,
        entries: [
          ServerTranscriptEntry(
            key: "tool:read", position: 0, revision: 1,
            payload: .object([
              "sessionUpdate": .string("tool_call"), "toolCallId": .string("read-\(itemID)"),
              "title": .string("Read source"), "status": .string("completed"), "statePosition": .number(0),
            ]))
        ])
    }
    let model = SessionModel(
      serverTransport: .init(client: client, sessionId: sessionID), sessionId: sessionID.uuidString)
    defer { model.shutdown() }
    await model.loadHistoryForInitialDisplay()
    for id in ids { #expect(await model.transcriptDetails.load(itemId: id)) }
    for item in model.conversation {
      guard case let .assistant(message) = item else { continue }
      #expect(message.turn.toolCalls.count == 1)
      #expect(message.turn.hasHydratedWorkedDetails)
      #expect(!message.turn.hasDeferredWorkedDetails)
    }
    #expect(await model.transcriptDetails.load(itemId: ids[0]))
    #expect(client.transcriptDetailRequestCount == ids.count)
  }

  @Test func detailsCachedForAnOlderRevisionAreFetchedAgain() async {
    let sessionID = UUID()
    let itemUUID = UUID()
    let itemID = itemUUID.uuidString
    let client = FakeSessionServerClient(sessionId: sessionID)
    var item = transcriptStateItem(id: itemUUID, sessionId: sessionID, text: "Answer", hasDetails: true)
    client.initialTranscriptPage = ServerTranscriptPage(items: [item], hasMore: false, eventCursor: 1)
    client.transcriptDetailsByItem[itemID] = readDetails(itemID: itemID, revision: 1, toolCallID: "first-read")
    let model = SessionModel(
      serverTransport: .init(client: client, sessionId: sessionID), sessionId: sessionID.uuidString)
    defer { model.shutdown() }
    await model.loadHistoryForInitialDisplay()
    #expect(await model.transcriptDetails.load(itemId: itemID))

    item.revision = 2
    client.initialTranscriptPage = ServerTranscriptPage(items: [item], hasMore: false, eventCursor: 2)
    client.transcriptDetailsByItem[itemID] = readDetails(itemID: itemID, revision: 2, toolCallID: "second-read")
    await model.loadHistoryForInitialDisplay()
    #expect(await model.transcriptDetails.load(itemId: itemID))

    #expect(client.transcriptDetailRequestCount == 2)
    guard case let .assistant(message) = model.conversation.first else { Issue.record("Missing turn"); return }
    #expect(message.turn.toolCalls.map(\.toolCallId) == ["second-read"])
  }

  @Test func longTextLoadsCompletelyBeforeItsHistoryPageIsPublished() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    let blocks = ["```swift\n" + String(repeating: "😀a", count: 9_000), "let value = ", "123\n```\nAfter"]
    let text = blocks.joined()
    let resource = try resource(name: "text", encoding: "text", count: blocks.count, size: text.utf16.count * 2)
    client.transcriptBodyHandler = { _, _, _, position in
      try Self.block(position: position, text: blocks[position], revision: 1)
    }
    let transport = ServerSessionTransport(client: client, sessionId: sessionID)
    let original = UserMessage(text: "Preview", textResource: resource)
    let page = TranscriptHistoryPage(conversation: [.user(original)], hasMore: false, eventCursor: 4)
    let loaded = try await transport.completeHistoryPage(page)
    guard case let .user(message) = loaded.conversation.first else { Issue.record("Missing message"); return }
    #expect(message.id == original.id)
    #expect(message.text == text)
    #expect(message.textResource == nil)
    #expect(client.transcriptBodyRequests.sorted() == [0, 1, 2])
  }

  @Test func unavailableBodyDoesNotBlockTheRestOfHistory() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    var prompt = transcriptStateItem(sessionId: sessionID, role: .user, text: "Preview")
    prompt.textResource = try resource(name: "text", encoding: "text", count: 1, size: 24)
    let reply = transcriptStateItem(sessionId: sessionID, text: "Answer")
    client.initialTranscriptPage = ServerTranscriptPage(items: [prompt, reply], hasMore: false, eventCursor: 3)
    let clock = ManualSessionConnectionRecoveryScheduler()
    let model = SessionModel(
      serverTransport: .init(client: client, sessionId: sessionID), sessionId: sessionID.uuidString,
      connectionRecoveryScheduler: clock.scheduler)
    defer { model.shutdown() }

    await model.loadHistoryForInitialDisplay()
    await awaitObserved { clock.pendingCount == 1 }
    #expect(model.errorMessage == nil)
    #expect(model.conversation.count == 2)
    #expect(model.serverEventCursor == 3)
    #expect(model.conversation.first?.userPrompt?.textResource == prompt.textResource)
    let failed = try #require(model.conversation.first)
    #expect(failed.hasIncompleteContent)
    client.transcriptBodyHandler = { _, _, _, position in
      try Self.block(position: position, text: "Preview text", revision: 1)
    }
    #expect(model.transcriptSync.isBusy)
    clock.advance()
    await awaitObserved { !model.transcriptSync.isBusy }
    #expect(model.conversation.first?.userPrompt?.text == "Preview text")
    #expect(model.conversation.first?.hasIncompleteContent == false)
    #expect(model.conversation.last?.id.uuidString == reply.id)
  }

  @Test func changedBodyMetadataIsRefreshedWithoutReplacingOtherMessages() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    var prompt = transcriptStateItem(sessionId: sessionID, role: .user, text: "Preview")
    prompt.textResource = try resource(name: "text", encoding: "text", count: 1, size: 24)
    let reply = transcriptStateItem(sessionId: sessionID, text: "Answer")
    let transport = ServerSessionTransport(client: client, sessionId: sessionID)
    let preview = transport.historyPage(from: .init(items: [prompt, reply], hasMore: false, eventCursor: 1))
    prompt.textResource = nil
    prompt.text = "Updated prompt"
    client.initialTranscriptPage = .init(items: [prompt], hasMore: false, eventCursor: 2)
    let model = SessionModel(serverTransport: transport, sessionId: sessionID.uuidString)
    defer { model.shutdown() }
    await model.loadHistoryForInitialDisplay(preloaded: preview)
    await awaitObserved { !model.transcriptSync.isBusy }
    #expect(model.conversation.first?.userPrompt?.text == "Updated prompt")
    #expect(model.conversation.last?.id.uuidString == reply.id)
    #expect(model.serverEventCursor == 1)
  }

  @Test func latestActivityLoadsBeforeEarlierStepsAndSurvivesFailure() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    let reply = transcriptStateItem(sessionId: sessionID, text: "Answer", hasDetails: true)
    let itemID = reply.id
    client.initialTranscriptPage = ServerTranscriptPage(items: [reply], hasMore: false, eventCursor: 1)
    let clock = ManualSessionConnectionRecoveryScheduler()
    let model = SessionModel(
      serverTransport: .init(client: client, sessionId: sessionID), sessionId: sessionID.uuidString,
      connectionRecoveryScheduler: clock.scheduler)
    defer { model.shutdown() }

    await model.loadHistoryForInitialDisplay()
    #expect(client.transcriptDetailCursors.isEmpty)
    client.transcriptDetailHandler = { _, cursor in
      guard cursor == "latest" else { throw CodevisorServerClientError.httpStatus(503, "") }
      var latest = readDetails(itemID: itemID, revision: 1, toolCallID: "recent")
      latest.entries[0].position = 8
      latest.entries[0].payload = .object([
        "sessionUpdate": .string("tool_call"), "toolCallId": .string("recent"),
        "title": .string("Recent"), "statePosition": .number(8),
      ])
      latest.previousBefore = "before"
      return latest
    }
    model.transcriptDetails.loadRecent(itemId: itemID)
    await awaitObserved { !model.transcriptSync.isBusy }
    #expect(client.transcriptDetailCursors == ["latest"])
    let visible = try #require(model.activeItem)
    let rows = TranscriptActiveRowProjection.rows(for: visible)
    #expect(rows.contains { $0.workedSection?.role == .earlierHistoryToggle })

    model.transcriptDetails.loadEarlier(itemId: itemID)
    model.transcriptDetails.loadEarlier(itemId: itemID)
    await awaitObserved { clock.pendingCount == 1 }
    #expect(model.activeItem == visible)
    #expect(model.errorMessage == nil)
    client.transcriptDetailHandler = nil
    client.transcriptDetailsByItem[itemID] = readDetails(itemID: itemID, revision: 1, toolCallID: "older")
    clock.advance()
    await awaitObserved { !model.transcriptSync.isBusy }
    #expect(client.transcriptDetailCursors == ["latest", "before", "before"])
    guard case let .assistant(message) = model.activeItem else { Issue.record("Missing reply"); return }
    #expect(message.turn.toolCalls.map(\.toolCallId) == ["older", "recent"])
    #expect(message.turn.earlierDetailCursor == nil)
  }

  @Test func finishingWhileOfflinePreservesEarlierStepsAlreadyOpened() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    var reply = transcriptStateItem(sessionId: sessionID, hasDetails: true, generating: true)
    let id = reply.id
    client.initialTranscriptPage = .init(items: [reply], hasMore: false, eventCursor: 1)
    var latest = readDetails(itemID: id, revision: 1, toolCallID: "recent")
    latest.entries[0].position = 8
    latest.entries[0].payload = .object([
      "sessionUpdate": .string("tool_call"), "toolCallId": .string("recent"),
      "title": .string("Recent"), "statePosition": .number(8),
    ])
    latest.previousBefore = "before"
    client.transcriptDetailsByItem[id] = latest
    let model = SessionModel(
      serverTransport: .init(client: client, sessionId: sessionID), sessionId: sessionID.uuidString)
    defer { model.shutdown() }
    await model.loadHistoryForInitialDisplay()
    await awaitObserved { !model.transcriptSync.isBusy }
    client.transcriptDetailsByItem[id] = readDetails(itemID: id, revision: 1, toolCallID: "older")
    model.transcriptDetails.loadEarlier(itemId: id)
    await awaitObserved { !model.transcriptSync.isBusy }

    reply.isGenerating = false
    reply.revision = 2
    reply.text = "All checks complete."
    client.initialTranscriptPage = .init(items: [reply], hasMore: false, eventCursor: 2)
    latest.revision = 2
    client.transcriptDetailsByItem[id] = latest
    await model.reconcileFromServer()
    await awaitObserved { !model.transcriptSync.isBusy }
    guard case let .assistant(message) = model.activeItem else { Issue.record("Missing reply"); return }
    #expect(!message.turn.isGenerating)
    #expect(message.turn.toolCalls.map(\.toolCallId) == ["older", "recent"])
    #expect(message.turn.earlierDetailCursor == nil)
    guard case let .text(_, answer) = message.turn.finalText else { Issue.record("Missing result"); return }
    #expect(answer == "All checks complete.")
  }

  @Test func openingActivityDefersLargeToolOutputUntilRequested() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    let reply = transcriptStateItem(sessionId: sessionID, text: "Answer", hasDetails: true)
    client.initialTranscriptPage = ServerTranscriptPage(items: [reply], hasMore: false, eventCursor: 1)
    let model = SessionModel(
      serverTransport: .init(client: client, sessionId: sessionID), sessionId: sessionID.uuidString)
    defer { model.shutdown() }
    let output: JSONValue = .object(["text": .string("Original output")])
    let encoded = String(decoding: try JSONEncoder().encode(output), as: UTF8.self)
    var resource = try resource(name: "rawOutput", encoding: "json", count: 1, size: encoded.utf8.count)
    resource.itemId = reply.id
    var page = readDetails(itemID: reply.id, revision: 1, toolCallID: "read")
    let metadata = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(resource))
    page.entries[0].payload = .object([
      "sessionUpdate": .string("tool_call"), "toolCallId": .string("read"), "title": .string("Read"),
      "isSnapshot": .bool(true), "status": .string("completed"), "detailResource": metadata,
    ])
    client.transcriptDetailsByItem[reply.id] = page
    client.transcriptBodyHandler = { _, _, _, position in
      try Self.block(position: position, text: encoded, revision: 1)
    }
    await model.loadHistoryForInitialDisplay()
    model.transcriptDetails.loadRecent(itemId: reply.id)
    await awaitObserved { !model.transcriptSync.isBusy }
    guard case let .assistant(message) = model.activeItem else { Issue.record("Missing reply"); return }
    let call = try #require(message.turn.toolCalls.first)
    #expect(call.detailResource == resource)
    #expect(client.transcriptBodyRequests.isEmpty)
    model.transcriptDetails.loadTool(call)
    await awaitObserved { !model.transcriptSync.isBusy }
    guard case let .assistant(updated) = model.activeItem else { Issue.record("Missing reply"); return }
    #expect(updated.turn.toolCalls.first?.rawOutput == output)
    #expect(updated.turn.toolCalls.first?.detailResource == nil)
    #expect(client.transcriptBodyRequests == [0])
  }

  @Test func replacedBodyCannotMixGenerations() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    let resource = try resource(name: "text", encoding: "text", count: 2, size: 8)
    client.transcriptBodyHandler = { _, _, _, position in
      try Self.block(position: position, text: "aa", revision: position == 0 ? 1 : 2)
    }
    let content = ServerTranscriptContent(transport: .init(client: client, sessionId: sessionID))
    await #expect(throws: (any Error).self) {
      try await content.field(resource.fields[0], resource: resource)
    }
  }

  @Test func shortenedBodyReloadsCurrentHistoryInsteadOfPublishingAPartialMessage() async throws {
    let sessionID = UUID()
    let itemID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    client.initialTranscriptPage = ServerTranscriptPage(
      items: [transcriptStateItem(id: itemID, sessionId: sessionID, text: "Final answer")],
      hasMore: false, eventCursor: 2)
    let resource = try resource(name: "text", encoding: "text", count: 2, size: 8)
    client.transcriptBodyHandler = { _, _, _, position in
      if position == 1 { throw CodevisorServerClientError.httpStatus(404, "Body replaced") }
      return try Self.block(position: 0, text: "aa", revision: 1)
    }
    let page = TranscriptHistoryPage(
      conversation: [.user(UserMessage(text: "Preview", textResource: resource))], hasMore: false, eventCursor: 1)
    let loaded = try await ServerSessionTransport(client: client, sessionId: sessionID).completeHistoryPage(page)
    #expect(loaded.eventCursor == 2)
    guard case let .assistant(message) = loaded.conversation.first else { Issue.record("Missing answer"); return }
    #expect(message.id == itemID)
    guard case let .text(_, text) = message.turn.finalText else { Issue.record("Missing text"); return }
    #expect(text == "Final answer")
  }

  @Test func streamedToolFieldsUseTheOriginalStructuredOutput() async throws {
    let sessionID = UUID()
    let client = FakeSessionServerClient(sessionId: sessionID)
    let output: JSONValue = .object(["text": .string(String(repeating: "output\n", count: 5_000))])
    let encoded = String(decoding: try JSONEncoder().encode(output), as: UTF8.self)
    let resource = try resource(name: "rawOutput", encoding: "json", count: 1, size: encoded.utf8.count)
    client.transcriptBodyHandler = { _, _, _, position in
      try Self.block(position: position, text: encoded, revision: 1)
    }
    let transport = ServerSessionTransport(client: client, sessionId: sessionID)
    let stream = transport.streamEnvelopes(since: 0)
    var iterator = stream.makeAsyncIterator()
    let resourceJSON = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(resource))
    for revision in 1...2 {
      client.emit(
        ServerEventEnvelope(
          id: revision, serverId: "local", kind: "session.output", subjectId: sessionID.uuidString,
          createdAt: "2026-09-17T00:00:00.000Z",
          payload: .object([
            "sessionUpdate": .string("tool_call"), "toolCallId": .string("read"), "title": .string("Read"),
            "status": .string(revision == 1 ? "in_progress" : "completed"), "detailResource": resourceJSON,
          ])))
      guard case let .update(.toolCall(call)) = try await iterator.next()?.event else {
        Issue.record("Missing tool"); return
      }
      #expect(call.rawOutput == output)
      #expect(call.detailResource == nil)
    }
    #expect(client.transcriptBodyRequests == [0])
    client.finishEvents()
  }

  private func resource(name: String, encoding: String, count: Int, size: Int) throws -> ToolDetailResource {
    try JSONDecoder().decode(
      ToolDetailResource.self,
      from: JSONSerialization.data(withJSONObject: [
        "itemId": "item", "entryKey": "entry",
        "fields": [
          [
            "name": name, "encoding": encoding, "revision": 1, "generation": 1,
            "sizeBytes": size, "pageCount": count,
          ]
        ],
      ]))
  }

  private nonisolated static func block(position: Int, text: String, revision: Int) throws -> ServerTranscriptBodyPage {
    try JSONDecoder().decode(
      ServerTranscriptBodyPage.self,
      from: JSONSerialization.data(withJSONObject: [
        "position": position, "text": text, "revision": revision, "encoding": "text",
      ]))
  }
}

private func readDetails(itemID: String, revision: Int, toolCallID: String) -> ServerTranscriptItemDetails {
  ServerTranscriptItemDetails(
    itemId: itemID, revision: revision, eventCursor: revision,
    entries: [
      ServerTranscriptEntry(
        key: "tool:read", position: 0, revision: revision,
        payload: .object([
          "sessionUpdate": .string("tool_call"), "toolCallId": .string(toolCallID),
          "title": .string("Read source"), "status": .string("completed"), "statePosition": .number(0),
        ]))
    ])
}
