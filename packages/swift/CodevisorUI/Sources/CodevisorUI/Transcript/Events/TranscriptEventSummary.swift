import CodevisorCore
import SwiftUI

struct TranscriptEventSummary {
  private static let terminalSymbol = "terminal"

  let agentName: String?
  let title: String
  let icon: TranscriptEventIconKind?
  var namesPartyLast = false
  var others = 0
  var waiting: String?

  var sentence: String {
    let words = namesPartyLast ? [title, agentName] : [agentName, title]
    let sentence = (words + [andMore]).compactMap(\.self).joined(separator: " ")
    return [sentence, waiting].compactMap(\.self).joined(separator: ", ")
  }

  var andMore: String? {
    others > 0 ? "and \(others) more" : nil
  }

  @MainActor
  static func thread(_ marker: TranscriptEventMarker, agents: TranscriptEventAgents) -> TranscriptEventSummary {
    let count = marker.events.count
    if let last = marker.events.last, isWithVoiceAssistant(last) {
      return .init(title: count == 1 ? "1 voice message" : "\(count) voice messages", icon: nil)
    }
    return threadSummary(
      marker.events.last, title: count == 1 ? "1 message with" : "\(count) messages with", agents: agents)
  }

  static var generic: TranscriptEventSummary { .init(title: "Codevisor event", icon: .symbol("bolt")) }

  @MainActor
  init(marker: TranscriptEventMarker, agents: TranscriptEventAgents) {
    guard let named = marker.events.first(where: { $0.kind != .bookkeeping }) ?? marker.events.first else {
      self = Self.generic
      return
    }
    self.init(event: named, agents: agents)
    others = marker.eventCount - 1
    if marker.awaitsStep { waiting = TranscriptDeliveryRow.awaitingStepTitle }
  }

  @MainActor
  init(event: TranscriptEvent, agents: TranscriptEventAgents) {
    switch event.kind {
    case .plugin: self.init(title: Self.pluginEventTitle(event), icon: Self.pluginIcon(event))
    case .threadMessage: self = Self.threadMessage(event, agents: agents)
    case .feedPost: self = Self.feedPost(event, agents: agents)
    case .agentMessage: self = Self.agentSummary(event, title: "sent a message", agents: agents)
    case .agentTurnEnded: self = Self.agentSummary(event, title: Self.turnEndedTitle(event), agents: agents)
    case .agentWaitingForUser: self = Self.agentSummary(event, title: Self.waitingTitle(event), agents: agents)
    case .agentErrored: self = Self.agentSummary(event, title: "hit an error", agents: agents)
    case .jobFinished: self = Self.taskSummary(event, finished: "Job finished", failed: "Job failed")
    case .backgroundTaskFinished:
      self = Self.taskSummary(event, finished: "Background task finished", failed: "Background task failed")
    case .restarted: self.init(title: "Codevisor restarted", icon: .symbol("arrow.clockwise"))
    case .usageLimitReset: self.init(title: "Usage limit reset", icon: .symbol("clock.arrow.circlepath"))
    case .questionAnswered: self.init(title: "Answer delivered", icon: .symbol("questionmark.circle"))
    case .botCreated: self.init(title: "Bot created", icon: .symbol("sparkles"))
    case .bookkeeping: self = Self.generic
    }
  }

  init(agentName: String? = nil, title: String, icon: TranscriptEventIconKind?) {
    self.agentName = agentName
    self.title = title
    self.icon = icon
  }

  @MainActor
  private static func agentSummary(
    _ event: TranscriptEvent, title: String, agents: TranscriptEventAgents
  ) -> TranscriptEventSummary {
    .init(agentName: agents.name(for: event), title: title, icon: agents.icon(for: event))
  }

  @MainActor
  private static func threadMessage(_ event: TranscriptEvent, agents: TranscriptEventAgents) -> TranscriptEventSummary {
    guard event[attribute: "to"] != nil else {
      return .init(agentName: threadPartyName(event), title: "sent a message", icon: agents.threadPartyIcon(for: event))
    }
    return threadSummary(event, title: "Sent a message to", agents: agents)
  }

  @MainActor
  private static func feedPost(_ event: TranscriptEvent, agents: TranscriptEventAgents) -> TranscriptEventSummary {
    guard event[attribute: "from"] != "user" else {
      return .init(agentName: "You", title: "posted in the feed", icon: .symbol(FeedSymbol.name))
    }
    return .init(
      agentName: threadPartyName(event), title: "posted in the feed", icon: agents.threadPartyIcon(for: event))
  }

  @MainActor
  private static func threadSummary(
    _ event: TranscriptEvent?, title: String, agents: TranscriptEventAgents
  ) -> TranscriptEventSummary {
    var summary = TranscriptEventSummary(
      agentName: event.map(threadPartyName), title: title,
      icon: event.map(agents.threadPartyIcon) ?? .symbol(TranscriptEventAgents.threadSymbol))
    summary.namesPartyLast = true
    return summary
  }

  private static func isWithVoiceAssistant(_ event: TranscriptEvent) -> Bool {
    event[attribute: "botId"] == nil && event[attribute: "agentId"]?.lowercased() == VoiceAssistant.agentId
  }

  private static func threadPartyName(_ event: TranscriptEvent) -> String {
    guard let name = event[attribute: "name"], !name.isEmpty else { return "Agent" }
    return name
  }

  private static func turnEndedTitle(_ event: TranscriptEvent) -> String {
    event[attribute: "stopKind"] == "usageLimit" ? "paused at its usage limit" : "finished"
  }

  private static func waitingTitle(_ event: TranscriptEvent) -> String {
    event[attribute: "kind"] == "planApproval" ? "proposed a plan" : "asked a question"
  }

  private static func taskSummary(_ event: TranscriptEvent, finished: String, failed: String) -> TranscriptEventSummary
  {
    .init(title: didFail(event) ? failed : finished, icon: .symbol(terminalSymbol))
  }

  private static func didFail(_ event: TranscriptEvent) -> Bool {
    event[attribute: "status"] == "failed" || event[attribute: "state"] == "failed"
  }

  private static func pluginEventTitle(_ event: TranscriptEvent) -> String {
    event[attribute: "label"] ?? event[attribute: "eventTitle"] ?? "Plugin event"
  }

  private static func pluginIcon(_ event: TranscriptEvent) -> TranscriptEventIconKind {
    if let symbol = event[attribute: "symbol"] { return .symbol(symbol) }
    return event[attribute: "pluginId"].map(TranscriptEventIconKind.plugin) ?? .symbol("puzzlepiece.extension")
  }
}
