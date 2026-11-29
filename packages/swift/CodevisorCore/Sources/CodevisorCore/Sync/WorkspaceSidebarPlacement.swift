import Foundation

struct WorkspaceSidebarPlacement: Equatable {
  let position: String
  let serverId: String
  let projectId: UUID
  let isArchived: Bool
  let archivedAt: Date?
  let createdAt: Date
  let routingChatIds: [UUID]
  let hasChats: Bool
  let isRestoring: Bool

  init(_ workspace: Workspace) {
    position = workspace.effectiveSidebarPosition
    serverId = workspace.serverId
    projectId = workspace.projectId
    isArchived = workspace.isArchived
    archivedAt = workspace.archivedAt
    createdAt = workspace.createdAt
    routingChatIds = workspace.mainFirstChatSessionIds
    hasChats = !workspace.chatSessionIds.isEmpty
    isRestoring = workspace.isRestoring
  }
}
