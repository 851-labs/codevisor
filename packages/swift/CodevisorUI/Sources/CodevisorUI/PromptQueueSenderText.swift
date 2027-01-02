import CodevisorCore
import SwiftUI

public struct PromptQueueSenderText: View {
  private static let maxNameWidth: CGFloat = 140

  @Environment(AppEnvironment.self) private var environment: AppEnvironment?
  let event: TranscriptEvent

  public init?(_ item: ServerPromptQueueItem) {
    guard let sender = item.sentByAgentId else { return nil }
    event = TranscriptEvent(type: TranscriptEvent.agentMessageType, attributes: ["from": sender], body: item.text)
  }

  public var body: some View {
    let agents = TranscriptEventAgents(sessions: environment?.projectList.sessions ?? [], bots: environment?.bots)
    let name = agents.name(for: event)
    CappedWidthLayout(maxWidth: Self.maxNameWidth) {
      Text("from \(name)")
        .lineLimit(1)
        .truncationMode(.tail)
    }
    .font(.caption)
    .foregroundStyle(.secondary)
    .accessibilityLabel("Sent by \(name)")
  }
}
