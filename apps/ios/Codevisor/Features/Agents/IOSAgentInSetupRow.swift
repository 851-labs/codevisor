import CodevisorCore
import CodevisorUI
import SwiftUI

struct IOSAgentInSetupRow: View {
  let agent: SandboxAgentInSetup
  let serverId: String
  let remove: () -> Void

  private var details: HomeSidebarRowDetails {
    HomeSidebarRowDetails(
      title: agent.title, serverId: serverId, subtitle: agent.detail,
      rowStatus: agent.hasFailed ? .failed : .settingUp, showsStatusLabel: agent.hasFailed,
      leadingRow: HomeSidebarTabRow(
        id: agent.id, title: agent.title,
        icon: .chat(harnessId: agent.harnessId, fallbackSymbolName: "bubble.and.pencil"), status: .inProgress,
        chatSessionId: nil))
  }

  var body: some View {
    HomeSidebarRowLabel(details: details, showsChevron: false)
      .swipeActions(edge: .trailing, allowsFullSwipe: true) {
        if agent.hasFailed {
          Button(role: .destructive, action: remove) {
            Image(systemName: "trash")
          }
          .accessibilityLabel("Remove")
        }
      }
      .contextMenu {
        if agent.hasFailed {
          Button(role: .destructive, action: remove) {
            Label("Remove", systemImage: "trash")
          }
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityLabel(details.accessibilityLabel)
      .accessibilityIdentifier("agents.row.\(agent.title)")
  }
}
