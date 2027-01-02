import ACPKit
import Foundation
import Testing

@testable import TranscriptKit

@Suite("Steered message projection")
struct TranscriptSteerBubbleProjectionTests {
  @Test("A waiting steer is a bubble under the live turn with its Waiting on tool row, until it is delivered")
  func waitingSteerProjectsBelowTheLiveTurn() throws {
    let first = UserMessage(text: "run the checks")
    let steer = UserMessage(text: "also bump the version")
    let later = UserMessage(text: "and update the changelog")
    let running = AssistantMessage(turn: AssistantTurn(isGenerating: true))

    let waiting = try TranscriptRowProjectionCache.project(
      input(
        settled: [.user(first)], active: .assistant(running), outgoing: [steer, later],
        deliveries: [steer.id: .awaitingStep]),
      options: .init(includesConnectingRow: false))
    let delivered = try TranscriptRowProjectionCache.project(
      input(settled: [.user(first), .user(steer)], active: .assistant(running), outgoing: [later]),
      options: .init(includesConnectingRow: false))

    #expect(
      waiting.map(\.id) == [
        .message(first.id), .activeChrome(running.id, .activity), .message(steer.id), .delivery(steer.id),
        .message(later.id),
      ])
    #expect(waiting[3].content == .delivery(steer.id, .awaitingStep))
    #expect(!delivered.contains { $0.id == .delivery(steer.id) })
    #expect(delivered.contains { $0.id == .message(steer.id) })
  }

  @Test(
    "What another agent or Codevisor sent is the event line while it waits, never a bubble",
    arguments: [
      UserMessage(text: "Two nits on the PR", sentByAgentId: "agent-1"),
      UserMessage(text: #"<codevisor-event type="session.turn_ended">Done</codevisor-event>"#, isEvent: true),
    ])
  func waitingEventIsALine(_ message: UserMessage) throws {
    let running = AssistantMessage(turn: AssistantTurn(isGenerating: true))
    let options = TranscriptProjectionOptions(includesConnectingRow: false)
    let marker = try #require(TranscriptEventMarker(message: message))

    let waiting = try TranscriptRowProjectionCache.project(
      input(settled: [], active: .assistant(running), outgoing: [message], deliveries: [message.id: .awaitingStep]),
      options: options)
    let absorbed = try TranscriptRowProjectionCache.project(
      input(settled: [], active: .assistant(running), outgoing: [message]), options: options)
    let opening = try TranscriptRowProjectionCache.project(
      input(settled: [], active: nil, pending: message, outgoing: [], deliveries: [message.id: .awaitingStep]),
      options: options)

    #expect(waiting.last?.content == .eventMarker(marker.awaitingStep(), inBotConversation: false))
    #expect(absorbed.last?.content == .eventMarker(marker, inBotConversation: false))
    #expect(opening.first?.content == .eventMarker(marker.awaitingStep(), inBotConversation: false))
    let shown = Set((waiting + absorbed + opening).map(\.id))
    #expect(shown.isDisjoint(with: [.message(message.id), .delivery(message.id)]))
  }

  private func input(
    settled: [ConversationItem],
    active: ConversationItem?,
    pending: UserMessage? = nil,
    outgoing: [UserMessage],
    deliveries: [UUID: TranscriptDelivery] = [:]
  ) -> TranscriptProjectionInput {
    TranscriptProjectionInput(
      settledConversation: settled,
      pendingUserMessage: pending,
      activeItem: active,
      setupPhases: [],
      waitingBackgroundTaskDescription: nil,
      waitingHarnessUpdateName: nil,
      isLoadingInitialHistory: false,
      sessionErrorMessage: nil,
      status: .idle,
      outgoingMessages: outgoing,
      deliveries: deliveries
    )
  }
}
