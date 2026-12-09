import Foundation

struct NewChatPromotionTarget: Equatable {
  let sessionId: UUID
  let serverId: String
  let workspaceId: UUID
  let navigationTitle: WorkspaceNavigationTitle
}
