import Foundation
import Testing

@testable import CodevisorCore

@Suite("A thread in the transcript")
struct PresentedThreadTests {
  @Test("Each thread message becomes a bot bubble that names its author and its harness")
  func messagesNameTheirAuthors() {
    let record = ServerBot.fixture(name: "Release")
    let releaseSide = ServerThreadParticipant(
      kind: .bot, name: "Release", agentId: record.sessionId, botId: record.id.uppercased())
    let agent = ServerThreadParticipant(
      kind: .agent, name: "Fix login", agentId: "agent-1", machineId: "machine-b", harnessId: "codex")
    let messages = [
      ServerThreadMessage(
        id: "m1", threadId: "t1", sequence: 1, from: agent, text: "Login is **fixed**.",
        createdAt: "2026-11-12T10:00:00.000Z"),
      ServerThreadMessage(
        id: "m2", threadId: "t1", sequence: 2, from: releaseSide, text: "Thanks.",
        createdAt: "2026-11-12T10:00:05.000Z"),
    ]

    let thread = ServerThread(threadId: "t1", participants: [agent, releaseSide])

    let conversation = TranscriptBotConversation.thread(messages, in: thread)

    #expect(conversation.messages.map(\.id) == ["m1", "m2"])
    #expect(conversation.messages.map(\.sender) == [.bot, .bot])
    #expect(
      conversation.messages.map(\.author) == [
        TranscriptBotAuthor(id: "agent-1", name: "Fix login", harnessId: "codex"),
        TranscriptBotAuthor(id: record.id.uppercased(), name: "Release"),
      ])
    #expect(conversation.messages.map(\.text) == ["Login is **fixed**.", "Thanks."])
    #expect(conversation.messages[1].sentAt == conversation.messages[0].sentAt?.addingTimeInterval(5))
    #expect(!conversation.isWorking)
  }

  @Test("In a voice chat, what the user said is their own message and the bot's reply a plain bubble, with no authors")
  func voiceChatReadsAsAChatWithTheBot() {
    let record = ServerBot.fixture(name: "Release")
    let releaseSide = ServerThreadParticipant(
      kind: .bot, name: "Release", agentId: record.sessionId, botId: record.id)
    let voice = ServerThreadParticipant(kind: .agent, name: "Voice assistant", agentId: VoiceAssistant.agentId)
    let thread = ServerThread(threadId: "t1", participants: [voice, releaseSide])
    let messages = [
      ServerThreadMessage(
        id: "m1", threadId: "t1", sequence: 1, from: voice, text: "Did the build pass?",
        createdAt: "2026-11-12T10:00:00.000Z"),
      ServerThreadMessage(
        id: "m2", threadId: "t1", sequence: 2, from: releaseSide, text: "Yes.", createdAt: "2026-11-12T10:00:05.000Z"),
    ]

    let conversation = TranscriptBotConversation.thread(messages, in: thread)

    #expect(conversation.messages.map(\.sender) == [.user, .bot])
    #expect(conversation.messages.map(\.author) == [nil, nil])
    #expect(conversation.messages.map(\.text) == ["Did the build pass?", "Yes."])
  }
}
