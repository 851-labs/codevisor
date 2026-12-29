import CodevisorUI
import SwiftUI

struct ChildAgentsPill: View {
  let content: ChildAgentsPillContent
  let glassNamespace: Namespace.ID
  @State private var isShowingChildren = false

  var body: some View {
    ComposerAccessoryPill(
      Text(content.summary.title).monospacedDigit(), id: .childAgents, in: glassNamespace,
      action: { isShowingChildren.toggle() }
    ) {
      glyph
    }
    .fixedSize()
    .popover(isPresented: $isShowingChildren, arrowEdge: .top) {
      ChildAgentsPopover(agents: content.agents, store: content.store) { isShowingChildren = false }
    }
    .onChange(of: content.agents.isEmpty) { _, isEmpty in
      if isEmpty { isShowingChildren = false }
    }
    .help("Show child agents")
    .accessibilityLabel(accessibilityLabel)
  }

  private var accessibilityLabel: String {
    let summary = content.summary
    guard summary.isWorking else { return summary.title }
    return "\(summary.title), \(summary.workingCount) working"
  }

  @ViewBuilder
  private var glyph: some View {
    let summary = content.summary
    if summary.isWorking {
      AgentActivityIndicator()
    } else if let harnessId = summary.sharedHarnessId {
      HarnessIcon(harnessId: harnessId, fallbackSymbolName: "bubble.and.pencil", size: ComposerAccessoryRow.iconSize)
    } else {
      Circle()
        .frame(width: Self.dotDiameter, height: Self.dotDiameter)
    }
  }

  private static let dotDiameter: CGFloat = 6
}
