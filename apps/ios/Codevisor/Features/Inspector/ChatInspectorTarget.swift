import CodevisorCore
import SwiftUI

enum ChatInspectorTarget: Identifiable, Hashable {
  case bot(serverId: String, id: UUID)
  case agent(serverId: String, sessionId: UUID, workspaceId: UUID)

  var id: Self { self }

  var presentation: String {
    switch self {
    case .bot: "bot_inspector"
    case .agent: "agent_inspector"
    }
  }

  static func bot(_ bot: Bot) -> Self {
    .bot(serverId: bot.serverId, id: bot.id)
  }
}

extension EnvironmentValues {
  @Entry var chatInspector: Binding<ChatInspectorTarget?>?
}
