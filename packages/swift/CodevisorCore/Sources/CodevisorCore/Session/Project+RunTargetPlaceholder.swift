import CodevisorProtocol
import Foundation

extension Project {
  public static let runTargetPlaceholderID = UUID(
    uuidString: "00000000-0000-0000-0000-00000000C0DE"
  )!

  public static func runTargetPlaceholder(serverId: String) -> Project {
    fromFolder(
      URL(fileURLWithPath: "/"),
      id: runTargetPlaceholderID,
      serverId: serverId
    )
  }

  public var isRunTargetPlaceholder: Bool {
    id == Self.runTargetPlaceholderID
  }

  public static func scratchAwaitingFolder(serverId: String) -> Project {
    Project(serverId: serverId, name: "", isScratch: true)
  }

  public var awaitsScratchFolder: Bool {
    isScratch && location(for: serverId) == nil
  }

  public var lacksFolder: Bool {
    isRunTargetPlaceholder || awaitsScratchFolder
  }

  public func initialWorkspaceName(startedBy session: ChatSession) -> String {
    if let worktreeName = session.worktreeName { return worktreeName }
    return awaitsScratchFolder ? session.title : name
  }
}

extension ComposerDraftStore.Draft {
  public func restoredProject(
    in projects: [Project],
    defaultServerId: String
  ) -> Project? {
    let serverId = projectServerId ?? defaultServerId
    if projectId == Project.runTargetPlaceholderID {
      return .runTargetPlaceholder(serverId: serverId)
    }
    guard let project = projects.first(where: { $0.serverId == serverId && $0.id == projectId })
    else { return nil }
    return project.isScratch ? .runTargetPlaceholder(serverId: serverId) : project
  }
}
