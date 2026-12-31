import CodevisorCore
import Testing

@testable import CodevisorUI

@MainActor
struct TranscriptEventSummaryTests {
  private let agents = TranscriptEventAgents(sessions: [], bots: nil)

  private func title(_ attributes: [String: String]) -> String {
    let event = TranscriptEvent(type: "plugin.event", attributes: attributes, body: "")
    return TranscriptEventSummary(event: event, agents: agents).title
  }

  @Test("A plugin event is named by the event's title, next to the plugin's icon")
  func pluginEventTitle() {
    #expect(title(["plugin": "Slack", "event": "message.posted", "eventTitle": "New message"]) == "New message")
    #expect(title(["plugin": "Slack", "event": "message.posted"]) == "Plugin event")
  }

  @Test("A Clock wake-up is named by the automation's own label, next to its symbol")
  func clockEventLabel() {
    let event = TranscriptEvent(
      type: "plugin.event",
      attributes: [
        "plugin": "Clock", "pluginId": "codevisor.clock", "event": "every", "eventTitle": "On a schedule",
        "label": "Tuesdays at 3:00 PM", "symbol": "clock",
      ],
      body: "")
    let summary = TranscriptEventSummary(event: event, agents: agents)

    #expect(summary.title == "Tuesdays at 3:00 PM")
    guard case let .symbol(name) = summary.icon else {
      Issue.record("Expected a symbol icon")
      return
    }
    #expect(name == "clock")
  }

  @Test("Thread messages read as a count with the other side, and one alone says which way it went")
  func threadMessages() throws {
    let received = TranscriptEvent(
      type: "thread.message", attributes: ["threadId": "t1", "from": "bot", "botId": "b1", "name": "Triage"], body: "")
    let sent = TranscriptEvent(
      type: "thread.message", attributes: ["threadId": "t1", "to": "agent", "agentId": "a1", "name": ""], body: "")
    let one = try #require(marker("to", "Is it green?"))
    let two = try #require(marker("to", "Is it green?", "from", "Yes."))

    #expect(TranscriptEventSummary.thread(one, agents: agents).sentence == "1 message with Triage")
    #expect(TranscriptEventSummary.thread(two, agents: agents).sentence == "2 messages with Triage")
    #expect(TranscriptEventSummary(event: received, agents: agents).sentence == "Triage sent a message")
    #expect(TranscriptEventSummary(event: sent, agents: agents).sentence == "Sent a message to Agent")
  }

  @Test("Messages passed on from a voice call read as a count of voice messages, with no name and no icon")
  func voiceMessages() throws {
    let assistant = #"agentId="\#(VoiceAssistant.agentId)" name="Voice assistant""#
    let one = try #require(marker(with: assistant, "from", "What's next?"))
    let two = try #require(marker(with: assistant, "from", "What's next?", "to", "The review."))

    #expect(TranscriptEventSummary.thread(one, agents: agents).sentence == "1 voice message")
    #expect(TranscriptEventSummary.thread(two, agents: agents).sentence == "2 voice messages")
    #expect(TranscriptEventSummary.thread(two, agents: agents).icon == nil)
  }

  @Test("A feed post names who posted it")
  func feedPosts() {
    let mine = TranscriptEvent(type: "feed.post", attributes: ["postId": "p1", "from": "user"], body: "")
    let bots = TranscriptEvent(
      type: "feed.post", attributes: ["postId": "p2", "agentId": "a1", "name": "Triage"], body: "")

    #expect(TranscriptEventSummary(event: mine, agents: agents).sentence == "You posted in the feed")
    #expect(TranscriptEventSummary(event: bots, agents: agents).sentence == "Triage posted in the feed")
  }

  @Test("Events that arrive together name the first one and count the rest, also those only listed in a digest")
  func eventsThatArriveTogether() throws {
    let replies = """
      <codevisor-event type="session.digest" count="3">
      3 earlier events piled up while you were busy.
      </codevisor-event>

      <codevisor-event type="exec.task_finished" taskId="t1" state="exited">
      Built
      </codevisor-event>

      <codevisor-event type="session.restarted">
      Restarted
      </codevisor-event>
      """
    let together = try #require(TranscriptEventMarker(message: UserMessage(text: replies, isEvent: true)))

    #expect(
      TranscriptEventSummary(marker: together, agents: agents).sentence == "Background task finished and 4 more")
  }

  @Test("Every event a bot conversation shows has its own label, never the generic Codevisor event")
  func botConversationEventsHaveTheirOwnLabels() {
    let shown = [
      "plugin.event", "thread.message", "session.message", "execution.job_finished", "exec.task_finished",
      "session.restarted", "session.usage_limit_reset", "question.answered", "bot.created", "feed.post",
    ].map { TranscriptEvent(type: $0, body: "") }

    #expect(Set(shown.map(\.kind)) == Set(TranscriptEventKind.allCases.filter(\.showsInBotConversation)))
    #expect(shown.filter { TranscriptEventSummary(event: $0, agents: agents).title == generic }.map(\.type) == [])
  }

  private var generic: String { TranscriptEventSummary.generic.title }

  private func marker(
    with party: String = #"botId="b1" name="Triage""#, _ parts: String...
  ) -> TranscriptEventMarker? {
    let kind = party.hasPrefix("botId") ? "bot" : "agent"
    let events = stride(from: 0, to: parts.count, by: 2).map { index in
      """
      <codevisor-event type="thread.message" threadId="t1" \(parts[index])="\(kind)" \(party)>
      \(parts[index + 1])
      </codevisor-event>
      """
    }
    return TranscriptEventMarker(message: UserMessage(text: events.joined(separator: "\n"), isEvent: true))
  }
}
