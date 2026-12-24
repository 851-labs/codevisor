import CodevisorCore
import SwiftUI

struct AgentChatTitle: ViewModifier {
  let title: String
  var subtitle = ""
  let session: ChatSession?
  let workspaceId: UUID?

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
    content
      .navigationTitle(target == nil ? title : "")
      .navigationSubtitle(target == nil ? subtitle : "")
      .navigationBarTitleDisplayMode(.inline)
      .toolbarBackground(target == nil ? .automatic : .hidden, for: .navigationBar)
      .environment(\.hasGlassChatTitle, target != nil)
      .overlay {
        if target != nil { AgentStatusBarBackground() }
      }
      .toolbar {
        if let target, let inspector {
          ToolbarItem(placement: .principal) {
            AgentChatTitleButton(title: title, subtitle: subtitle) { inspector.wrappedValue = target }
          }
          .sharedBackgroundVisibility(.hidden)
        }
      }
  }
}

private struct AgentChatTitleButton: View {
  static let height: CGFloat = 44
  let title: String
  let subtitle: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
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
      .frame(maxWidth: 360, minHeight: Self.height, alignment: .leading)
      .contentShape(.capsule)
      .glassEffect(.regular.interactive(), in: .capsule)
    }
    .buttonStyle(.plain)
    .foregroundStyle(.primary)
    .accessibilityHint("Open inspector")
    .accessibilityIdentifier("agent.header")
  }
}

private struct AgentStatusBarBackground: View {
  var body: some View {
    GeometryReader { proxy in
      Rectangle()
        .fill(.regularMaterial)
        .mask(LinearGradient(colors: [.black, .black, .clear], startPoint: .top, endPoint: .bottom))
        .frame(height: max(0, proxy.safeAreaInsets.top - AgentChatTitleButton.height))
        .frame(maxHeight: .infinity, alignment: .top)
        .ignoresSafeArea(.container, edges: .top)
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

extension EnvironmentValues {
  @Entry var hasGlassChatTitle = false
}
