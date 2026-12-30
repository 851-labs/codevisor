import Foundation

public struct ProjectGroupIndex: Sendable {
  public static let empty = ProjectGroupIndex([])

  public let groups: [ProjectGroup]
  private let positions: [MemberKey: Int]

  public init(_ projects: [Project]) {
    groups = ProjectGroup.grouping(projects)
    positions = Self.positions(of: groups)
  }

  public func group(containing serverId: String, projectId: UUID) -> ProjectGroup? {
    positions[MemberKey(serverId: serverId, projectId: projectId)].map { groups[$0] }
  }

  public func name(ofProject projectId: UUID, onServer serverId: String) -> String? {
    guard let group = group(containing: serverId, projectId: projectId), !group.primary.isScratch else { return nil }
    return group.name
  }

  private struct MemberKey: Hashable, Sendable {
    let serverId: String
    let projectId: UUID
  }

  private static func positions(of groups: [ProjectGroup]) -> [MemberKey: Int] {
    var positions: [MemberKey: Int] = [:]
    for (index, group) in groups.enumerated() {
      for member in group.members {
        let key = MemberKey(serverId: member.serverId, projectId: member.id)
        if positions[key] == nil { positions[key] = index }
      }
    }
    return positions
  }
}
