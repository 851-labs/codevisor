import ACPKit
import Foundation
import Testing
import TranscriptKit

@testable import CodevisorCore

extension SessionModelTests {
  @Test("A steer whose connection drops waits for it and goes out under the same action once it's back")
  func droppedSteerWaitsForTheConnection() async {
    let (client, model) = await busyNormalModel()
    client.promptDelivery.answerSteers(with: "steered")
    client.sendAttempts.failuresLeft = 1
    let (reconnection, reconnect) = AsyncStream.makeStream(of: Void.self)
    client.sendAttempts.reconnection = reconnection
    let message = UserMessage(text: "also check the tests")
    let id = message.id.uuidString.lowercased()

    let send = Task { await model.send(message) }
    await client.sendAttempts.connectionWaits.wait()

    #expect(model.transcriptOutgoingMessages.map(\.text) == ["also check the tests"])
    #expect(model.transcriptDeliveries.isEmpty)
    reconnect.finish()
    await send.value

    #expect(client.sendAttempts.actionIds.dropFirst() == [id, id])
    #expect(model.errorMessage == nil)
    client.emit(userEcho(1, client.sessionId, message))
    await settleUntil { model.outgoingMessages.isEmpty }
    #expect(userMessages(model).map(\.text) == ["first", "also check the tests"])
    model.shutdown()
  }

  @Test("A steer with no connection to wait on stays in the transcript as Not Delivered, and Try Again delivers it")
  func failedSteerStaysAsNotDelivered() async {
    let (client, model) = await busyNormalModel()
    client.promptDelivery.answerSteers(with: "steered")
    client.sendAttempts.failuresLeft = 1
    let message = UserMessage(text: "also check the tests")
    let id = message.id.uuidString.lowercased()

    await model.send(message)

    #expect(client.sendAttempts.actionIds.dropFirst() == [id])
    #expect(model.transcriptOutgoingMessages.map(\.text) == ["also check the tests"])
    #expect(model.transcriptDeliveries[message.id]?.isFailed == true)
    #expect(model.errorMessage == nil)

    await model.retryUnsentMessage(id: message.id)

    #expect(client.sendAttempts.actionIds.dropFirst() == [id, id])
    #expect(model.transcriptOutgoingMessages.map(\.text) == ["also check the tests"])
    #expect(model.transcriptDeliveries.isEmpty)

    client.emit(userEcho(1, client.sessionId, message))
    await settleUntil { model.outgoingMessages.isEmpty }
    #expect(userMessages(model).map(\.text) == ["first", "also check the tests"])
    model.shutdown()
  }

  @Test("A queued message waits in the queue row, never the transcript, and shows its failure there until Delete")
  func failedQueueSendStaysInTheQueueRow() async {
    let (client, model) = await busyNormalModel()
    client.promptFailure = .httpStatus(409, "Conflict")
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    client.holdPrompts(until: gate)
    let message = UserMessage(text: "after that, ship it")

    let send = Task { await model.send(message, delivery: .queue) }
    await client.promptRequests.wait(for: 2)
    let waiting = model.unsentQueuedMessages
    release.finish()
    await send.value

    #expect(waiting.map(\.text) == ["after that, ship it"])
    #expect(waiting.map(\.delivery) == [nil])
    #expect(model.transcriptOutgoingMessages.isEmpty)
    #expect(model.unsentQueuedMessages.map(\.delivery) == [.failed(reason: SessionModel.undeliveredReason)])

    model.deleteUnsentMessage(id: message.id)

    #expect(model.unsentQueuedMessages.isEmpty)
    #expect(model.transcriptDeliveries.isEmpty)
    model.shutdown()
  }

  @Test("A dropped queue send is retried with the same action id and leaves once it is in the queue")
  func droppedQueueSendLandsInQueue() async {
    let (client, model) = await busyNormalModel()
    client.sendAttempts.failuresLeft = 1
    client.reconnectsAtOnce()
    let message = UserMessage(text: "queue me")
    let id = message.id.uuidString.lowercased()

    await model.send(message, delivery: .queue)

    #expect(client.sendAttempts.actionIds.dropFirst() == [id, id])
    #expect(model.transcriptOutgoingMessages.isEmpty)
    model.promptQueue.apply([
      ServerPromptQueueItem(
        id: id, sessionId: client.sessionId.uuidString, text: "queue me",
        createdAt: "2026-10-21T00:00:00.000Z", updatedAt: "2026-10-21T00:00:00.000Z")
    ])
    #expect(model.outgoingMessages.isEmpty)
    model.shutdown()
  }

  @Test("A send that hasn't reached the server yet says Sending, whether or not the agent is working")
  func slowSendsSaySending() async throws {
    let (client, model) = normalModel()
    model.sendingNoticeDelay = .zero
    let idle = UserMessage(text: "start")
    let busy = UserMessage(text: "and this")

    let (idleGate, releaseIdle) = AsyncStream.makeStream(of: Void.self)
    client.holdPrompts(until: idleGate)
    let first = Task { await model.send(idle) }
    await client.promptRequests.wait()
    await settleUntil { model.transcriptDeliveries[idle.id] == .sending }
    releaseIdle.finish()
    await first.value
    #expect(model.transcriptDeliveries.isEmpty)

    let running = try #require(model.activeItem)
    let (busyGate, releaseBusy) = AsyncStream.makeStream(of: Void.self)
    client.holdPrompts(until: busyGate)
    let second = Task { await model.send(busy) }
    await client.promptRequests.wait(for: 2)
    await settleUntil { model.transcriptDeliveries[busy.id] == .sending }
    #expect(model.transcriptOutgoingMessages.map(\.text) == ["and this"])
    #expect(model.activeItem == running)
    releaseBusy.finish()
    await second.value

    #expect(model.transcriptDeliveries.isEmpty)
    model.shutdown()
  }

  @Test("An idle send whose connection blips goes out again under the same action without a failed turn")
  func idleSendRecoversFromABlip() async {
    let (client, model) = normalModel()
    client.sendAttempts.failuresLeft = 2
    client.reconnectsAtOnce()
    let message = UserMessage(text: "fix the build")
    let id = message.id.uuidString.lowercased()

    await model.send(message)

    #expect(client.sendAttempts.actionIds == [id, id, id])
    #expect(model.errorMessage == nil)
    #expect(userMessages(model).map(\.text) == ["fix the build"])
    #expect(!failedTurn(model))
    model.shutdown()
  }

  @Test("An idle send that can't reach the server keeps its turn open while it waits for the connection")
  func idleSendWaitsForTheConnection() async {
    let (client, model) = normalModel()
    client.sendAttempts.failuresLeft = 1
    let (reconnection, reconnect) = AsyncStream.makeStream(of: Void.self)
    client.sendAttempts.reconnection = reconnection
    let message = UserMessage(text: "fix the build")
    let id = message.id.uuidString.lowercased()

    let send = Task { await model.send(message) }
    await client.sendAttempts.connectionWaits.wait()

    #expect(model.isSending)
    #expect(userMessages(model).map(\.text) == ["fix the build"])
    #expect(model.transcriptDeliveries.isEmpty)
    #expect(!failedTurn(model))
    reconnect.finish()
    await send.value

    #expect(client.sendAttempts.actionIds == [id, id])
    #expect(model.errorMessage == nil)
    model.shutdown()
  }

  @Test("Retrying a turn that failed after the server took it sends a new request, so the server runs it again")
  func retryAfterAgentFailureUsesAFreshAction() async {
    let (client, model) = normalModel()
    client.echoOnPrompt = true
    let message = UserMessage(text: "fix the build")

    await model.send(message)
    #expect(!model.isSending)
    await model.retryResponse(to: message)

    let actions = client.sendAttempts.actionIds
    #expect(actions.count == 2)
    #expect(actions.first == message.id.uuidString.lowercased())
    #expect(actions.last != actions.first)
    model.shutdown()
  }

  private func normalModel() -> (FakeSessionServerClient, SessionModel) {
    let sessionId = UUID()
    let client = FakeSessionServerClient(sessionId: sessionId)
    client.echoOnPrompt = false
    let model = SessionModel(
      serverTransport: ServerSessionTransport(client: client, sessionId: sessionId),
      sessionId: sessionId.uuidString
    )
    model.sendingNoticeDelay = .seconds(3600)
    return (client, model)
  }

  private func busyNormalModel() async -> (FakeSessionServerClient, SessionModel) {
    let (client, model) = normalModel()
    await model.send("first")
    #expect(model.isSending)
    return (client, model)
  }

  private func failedTurn(_ model: SessionModel) -> Bool {
    model.conversation.contains { item in
      if case let .assistant(message) = item { return message.turn.stopDetail != nil }
      return false
    }
  }

  private func userEcho(_ id: Int, _ sessionId: UUID, _ message: UserMessage) -> ServerEventEnvelope {
    ServerEventEnvelope(
      id: id, serverId: "local", kind: "session.output", subjectId: sessionId.uuidString,
      createdAt: "2026-10-21T00:00:00.000Z",
      payload: .object([
        "role": .string("user"),
        "messageId": .string(message.id.uuidString.lowercased()),
        "text": .string(message.text),
      ]))
  }
}
