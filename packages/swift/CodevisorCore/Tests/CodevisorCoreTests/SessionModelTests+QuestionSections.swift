import ACPKit
import Foundation
import Testing

@testable import CodevisorCore

extension SessionModelTests {
  @Test(
    "Thinking alone cannot start the next section until the question resolves",
    arguments: [
      QuestionOutcome.answered, .autoResolved, .cancelled,
    ])
  func thinkingWhileAwaitingQuestion(_ outcome: QuestionOutcome) async {
    let model = questionSession()
    defer { model.shutdown() }
    let first = UUID()
    let continuation = UUID()
    let questions = [QuestionSpec(id: "color", question: "Which color?")]
    model.apply(.assistantItemStarted(first))
    model.apply(.update(.question(QuestionRequest(questionId: "q", questions: questions))))
    model.apply(.update(.agentThoughtChunk(.text(""))))

    guard case let .assistant(asked) = model.conversation.last else {
      Issue.record("Missing question")
      return
    }
    #expect(!asked.turn.isThinking)
    #expect(asked.turn.interactions.items.map(\.isPending) == [true])
    if outcome == .answered {
      await model.answerQuestion(answers: ["color": QuestionAnswerEntry(answers: ["Sage"])])
    }
    model.apply(.update(.agentThoughtChunk(.text(""))))
    #expect(model.conversation.map(\.id) == [first])

    let resolution = QuestionResolution(
      questionId: "q", outcome: outcome, questions: questions, assistantItemId: continuation.uuidString)
    model.apply(.update(.questionResolved(resolution)))
    model.apply(.update(.agentThoughtChunk(.text(""))))
    guard case let .assistant(resumed) = model.activeItem else {
      Issue.record("Missing resumed work")
      return
    }
    #expect(resumed.id == continuation)
    #expect(resumed.turn.showsWorkedThinkingLine(.planning))
  }

  @Test("Work during an open question does not hide the answer or the server's follow-up")
  func questionAnsweredDuringWork() {
    let model = questionSession()
    defer { model.shutdown() }
    let first = UUID()
    let continuation = UUID()
    let questions = [QuestionSpec(id: "db", question: "Which database?")]
    model.apply(.assistantItemStarted(first))
    model.apply(.update(.question(QuestionRequest(questionId: "q", questions: questions))))
    model.apply(.update(.agentThoughtChunk(.text(""))))
    var lookup = ToolCall(toolCallId: "lookup", title: "Lookup", kind: .fetch, status: .inProgress)
    model.apply(.update(.toolCall(lookup)))

    let resolution = QuestionResolution(
      questionId: "q", outcome: .answered, questions: questions,
      answers: ["db": QuestionAnswerEntry(answers: ["SQLite"])], assistantItemId: continuation.uuidString)
    model.apply(.update(.questionResolved(resolution)))
    lookup.status = .completed
    model.apply(.update(.toolCall(lookup)))
    var patch = AgentMessagePatch(
      messageId: "answer", text: "Done", offset: 0, totalLength: 4, generation: 0, stateRevision: 7, phase: .final)
    patch.chatItemId = continuation.uuidString
    model.apply(.update(.agentMessagePatch(patch)))
    #expect(model.isSending)
    model.apply(.finished(.endTurn, stopDetail: nil))

    #expect(!model.isSending)
    #expect(model.pendingQuestion == nil)
    #expect(model.conversation.map(\.id) == [first, continuation])
    guard case let .assistant(asked) = model.conversation.first,
      case let .assistant(reply) = model.conversation.last
    else { Issue.record("Expected a question and a reply"); return }
    #expect(asked.turn.interactions.items.map(\.isPending) == [false])
    #expect(asked.turn.toolCalls.map(\.status) == [.completed])
    #expect(reply.turn.toolCalls.isEmpty)
    guard case let .text(_, markdown) = reply.turn.finalText else {
      Issue.record("Missing follow-up after answering the question")
      return
    }
    #expect(markdown == "Done")
  }

  @Test("Answering a question restored from history keeps the original section and streams the reply")
  func answerRestoredQuestion() async throws {
    let sessionId = UUID()
    let client = FakeSessionServerClient(sessionId: sessionId)
    var page = cancellationTranscriptPage(
      sessionId: sessionId, isGenerating: false, stopReason: nil, text: "Checking databases")
    let first = try #require(page.items.first.flatMap { UUID(uuidString: $0.id) })
    let questions = [QuestionSpec(id: "db", question: "Which database?")]
    page.pendingQuestion = QuestionRequest(questionId: "q", questions: questions)
    client.initialTranscriptPage = page
    let model = questionSession(client: client)
    defer { model.shutdown() }
    await model.loadHistoryForInitialDisplay()

    let continuation = UUID()
    let resolution = QuestionResolution(
      questionId: "q", outcome: .answered, questions: questions, assistantItemId: continuation.uuidString)
    model.apply(.update(.questionResolved(resolution)))

    #expect(model.conversation.map(\.id) == [first, continuation])
    #expect(model.isSending)
    #expect(model.pendingQuestion == nil)
  }

  private func questionSession(
    client: FakeSessionServerClient = FakeSessionServerClient(sessionId: UUID())
  ) -> SessionModel {
    SessionModel(
      serverTransport: ServerSessionTransport(client: client, sessionId: client.sessionId),
      sessionId: client.sessionId.uuidString
    )
  }

  @Test("An agent question ends the running section, and a reply sent instead resumes work after the reply")
  func transcriptQuestionSplitsWorkedSections() throws {
    let model = questionSession()
    defer { model.shutdown() }
    let firstSection = UUID()
    let resumedSection = UUID()
    let questions = [QuestionSpec(id: "db", question: "Which database?", options: [QuestionOption(label: "Postgres")])]
    let request = QuestionRequest(questionId: "q", questions: questions)
    func turn(_ id: UUID) -> AssistantTurn? {
      model.conversation.lazy.compactMap { item -> AssistantTurn? in
        guard case let .assistant(message) = item, message.id == id else { return nil }
        return message.turn
      }.first
    }

    model.apply(.assistantItemStarted(firstSection))
    model.apply(.update(.question(request)))

    #expect(model.activeItem == nil)
    #expect(model.isSending)
    #expect(model.pendingQuestion == request)
    #expect(turn(firstSection)?.isGenerating == false)
    #expect(turn(firstSection)?.interactions.items.map(\.isPending) == [true])

    model.apply(
      .userMessage(id: UUID().uuidString, text: "Use SQLite", attachments: [], assistantItemId: resumedSection))
    model.apply(
      .update(
        .questionResolved(
          QuestionResolution(
            questionId: "q", outcome: .replied, questions: questions, assistantItemId: resumedSection.uuidString))))

    #expect(model.pendingQuestion == nil)
    #expect(turn(firstSection)?.interactions.items.map(\.isPending) == [false])
    #expect(model.activeItem?.id == resumedSection)
    guard case let .user(reply) = model.settledConversation.last else {
      Issue.record("expected the reply to follow the question's section")
      return
    }
    #expect(reply.text == "Use SQLite")
  }
}
