import Foundation

public enum HomeRoute: Hashable, Sendable {
  case newChat(serverId: String?)

  case workspace(
    serverId: String,
    workspaceId: UUID,
    anchorSessionId: UUID?,
    preferredChatSessionId: UUID?,
    preferredPaneId: UUID? = nil,
    preferredLeafId: UUID? = nil
  )

  case bot(serverId: String, botId: UUID)

  case agent(serverId: String, sessionId: UUID, workspaceId: UUID? = nil)

  case feed

  case feedThread(FeedThreadTarget)

  public var isNewChat: Bool {
    if case .newChat = self { return true }
    return false
  }

  public var isFeed: Bool {
    switch self {
    case .feed, .feedThread: true
    case .newChat, .workspace, .bot, .agent: false
    }
  }

  public var anchorSessionId: UUID? {
    guard case let .workspace(_, _, anchorSessionId, _, _, _) = self else { return nil }
    return anchorSessionId
  }
}
