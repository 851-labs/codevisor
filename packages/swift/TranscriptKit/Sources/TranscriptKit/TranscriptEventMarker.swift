import Foundation

public struct TranscriptEventMarker: Sendable, Equatable {
  public let messageID: UUID
  public let events: [TranscriptEvent]
  public private(set) var awaitsStep = false

  public init?(message: UserMessage) {
    guard let events = Self.events(of: message) else { return nil }

    self.messageID = message.id
    self.events = events
  }

  private init(messageID: UUID, events: [TranscriptEvent]) {
    self.messageID = messageID
    self.events = events
  }

  public var eventCount: Int {
    events.reduce(0) { $0 + $1.count }
  }

  public var threadID: String? {
    guard let threadID = events.first?.threadID, events.allSatisfy({ $0.threadID == threadID }) else { return nil }
    return threadID
  }

  var shownInBotConversation: TranscriptEventMarker? {
    let kept = events.filter(\.kind.showsInBotConversation)
    guard !kept.isEmpty else { return nil }

    return TranscriptEventMarker(messageID: messageID, events: kept)
  }

  func awaitingStep() -> TranscriptEventMarker {
    var marker = self
    marker.awaitsStep = true
    return marker
  }

  func merging(_ later: TranscriptEventMarker) -> TranscriptEventMarker {
    TranscriptEventMarker(messageID: messageID, events: events + later.events)
  }

  private static func events(of message: UserMessage) -> [TranscriptEvent]? {
    if message.isEvent { return TranscriptEventParser.events(in: message.text) }
    guard let sender = message.sentByAgentId else { return nil }

    return [agentMessage(message, from: sender)]
  }

  private static func agentMessage(_ message: UserMessage, from sender: String) -> TranscriptEvent {
    var attributes = ["from": sender]
    attributes["fromMachineId"] = message.sentByAgentMachineId
    return TranscriptEvent(type: TranscriptEvent.agentMessageType, attributes: attributes, body: message.text)
  }
}
