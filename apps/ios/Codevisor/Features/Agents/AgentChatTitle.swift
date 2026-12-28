import CodevisorCore
import SwiftUI

struct AgentChatTitle: ViewModifier {
  let title: String
  var subtitle = ""
  let session: ChatSession?
  let workspaceId: UUID?
  var fallbackToolbarRole: ToolbarRole = .automatic
  var newChatTitle: NewChatNavigationTitleTransition?

  @Environment(AppEnvironment.self) private var environment
  @Environment(\.chatInspector) private var inspector

  private var target: ChatInspectorTarget? {
    guard inspector != nil, let session,
      let id = workspaceId ?? environment.workspaces.workspaceId(forSession: session.id),
      let workspace = environment.navigationStore.workspaceEntries.entry(id).workspace,
      workspace.serverId == session.serverId, workspace.projectId == session.projectId
    else { return nil }
    return .agent(serverId: session.serverId, sessionId: session.id, workspaceId: id)
  }

  func body(content: Content) -> some View {
    let target = target
    let usesPrincipalTitle = target != nil || newChatTitle != nil
    content
      .navigationTitle(usesPrincipalTitle ? "" : title)
      .navigationSubtitle(usesPrincipalTitle ? "" : subtitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbarRole(usesPrincipalTitle ? .automatic : fallbackToolbarRole)
      .background {
        if usesPrincipalTitle {
          GeometryReader { proxy in
            Color.clear
              .toolbar {
                ToolbarItem(placement: .principal) {
                  principalTitle(target: target, barWidth: proxy.size.width)
                }
                .sharedBackgroundVisibility(.hidden)
              }
          }
          .containerRelativeFrame(.horizontal)
        }
      }
  }

  @ViewBuilder
  private func principalTitle(target: ChatInspectorTarget?, barWidth: CGFloat) -> some View {
    let width = AgentChatTitleCapsule.width(in: barWidth)
    if let newChatTitle {
      NewChatTitle(draft: title, transition: newChatTitle, width: width)
    } else if let target, let inspector {
      Button {
        inspector.wrappedValue = target
      } label: {
        AgentChatTitleCapsule(title: title, subtitle: subtitle, width: width)
      }
      .buttonStyle(.plain)
      .foregroundStyle(.primary)
      .accessibilityHint("Open inspector")
      .accessibilityIdentifier("agent.header")
    }
  }
}

private struct NewChatTitle: View {
  let draft: String
  let transition: NewChatNavigationTitleTransition
  let width: CGFloat

  var body: some View {
    let title = transition.title
    NewChatTitleContent(draft: draft, title: title, width: width, progress: title == nil ? 0 : 1)
      .frame(minWidth: width, maxWidth: width, minHeight: AgentChatTitleCapsule.height)
      .foregroundStyle(.primary)
      .allowsHitTesting(false)
      .accessibilityAddTraits(.isHeader)
  }
}

private struct NewChatTitleContent: View, Animatable {
  let draft: String
  let title: WorkspaceNavigationTitle?
  let width: CGFloat
  var progress: Double

  nonisolated var animatableData: Double {
    get { progress }
    set { progress = newValue }
  }

  var body: some View {
    let fadeOutEnd = 0.3
    if let title, progress >= fadeOutEnd {
      let reveal = (progress - fadeOutEnd) / (1 - fadeOutEnd)
      GlassEffectContainer {
        AgentChatTitleCapsule(title: title.title, subtitle: title.subtitle, width: width)
      }
      .scaleEffect(0.85 + 0.15 * reveal)
      .opacity(reveal)
      .transition(.identity)
    } else {
      let fade = progress / fadeOutEnd
      Text(draft)
        .font(.headline)
        .lineLimit(1)
        .offset(y: -4 * fade)
        .opacity(1 - fade)
        .transition(.identity)
    }
  }
}

private struct AgentChatTitleCapsule: View {
  static let height: CGFloat = 44
  let title: String
  let subtitle: String
  let width: CGFloat

  static func width(in barWidth: CGFloat) -> CGFloat {
    let sideButtonWidth: CGFloat = 44
    let edgeInset: CGFloat = 20
    let spacing: CGFloat = 12
    let reservedWidth = 2 * (edgeInset + sideButtonWidth + spacing)
    return min(360, max(0, barWidth - reservedWidth))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title)
        .font(.subheadline.bold())
      if !subtitle.isEmpty {
        Text(subtitle)
          .font(.footnote)
          .foregroundStyle(.primary.opacity(0.75))
      }
    }
    .lineLimit(1)
    .padding(.horizontal, 14)
    .frame(minWidth: width, maxWidth: width, minHeight: Self.height, alignment: .leading)
    .contentShape(.capsule)
    .glassEffect(.regular.interactive(), in: .capsule)
  }
}
