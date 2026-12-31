import CodevisorCore
import Foundation
import SwiftUI

public enum SidebarGrouping: String, CaseIterable, Codable, Sendable {
  case flat
  case project
  case machine

  public static let preferenceKey = "sidebar.grouping"
  public static let collapsedPreferenceKey = "sidebar.collapsedGroups"

  public var title: String {
    switch self {
    case .flat: "None"
    case .project: "Project"
    case .machine: "Machine"
    }
  }

  public var icon: Image {
    switch self {
    case .flat: Image(systemName: "rectangle.slash")
    case .project: SidebarRowDetail.project.icon
    case .machine: SidebarRowDetail.machine.icon
    }
  }

  public var listTitle: String {
    switch self {
    case .flat: "Workspaces"
    case .project: "Projects"
    case .machine: "Machines"
    }
  }

  var orderPreferenceKey: String? {
    switch self {
    case .flat: nil
    case .project: SidebarPreferenceKey.projectOrder
    case .machine: SidebarPreferenceKey.machineOrder
    }
  }
}

public enum SidebarPreferenceKey {
  public static let pinnedWorkspaces = AppEnvironment.pinnedWorkspacesKey
  public static let pinnedExpanded = "sidebar.pinnedExpanded"
  public static let listExpanded = "sidebar.listExpanded"
  public static let archivedExpanded = "sidebar.archivedExpanded"
  public static let botsExpanded = "sidebar.botsExpanded"
  public static let collapsedBotSections = "sidebar.collapsedBotSections"
  public static let botArchivedExpanded = "sidebar.botArchivedExpanded"
  public static let machineOrder = "sidebar.machineOrder"
  public static let projectOrder = "sidebar.projectOrder"

  public static let synced = Set(
    [SidebarGrouping.preferenceKey, pinnedWorkspaces, machineOrder, projectOrder, FeedModel.lastSeenKey]
      + SidebarRowDetail.preferenceKeys)
}

public let sidebarArchivedPageSize = 10

public struct NewChatTarget: Hashable, Codable, Sendable {
  public let serverId: String
  public let projectId: UUID?
  public let sandboxProfileId: String?

  public init(serverId: String, projectId: UUID?, sandboxProfileId: String? = nil) {
    self.serverId = serverId
    self.projectId = projectId
    self.sandboxProfileId = sandboxProfileId
  }

  public init(machine serverId: String) {
    self.init(serverId: serverId, projectId: nil)
  }

  public init(_ project: Project) {
    self.init(serverId: project.serverId, projectId: project.id)
  }

  public init(sandboxProfile profileId: String, on serverId: String) {
    self.init(serverId: serverId, projectId: nil, sandboxProfileId: profileId)
  }

  public var isBareMachine: Bool { projectId == nil && sandboxProfileId == nil }
}

public struct SidebarWorkspaceGroup: Identifiable, Equatable {
  public struct Heading: Equatable {
    public let title: String
    public let icon: SidebarGroupIcon
    public var newChatTarget: NewChatTarget?
    public var namesMachine = false

    public init(title: String, icon: SidebarGroupIcon, newChatTarget: NewChatTarget? = nil) {
      self.title = title
      self.icon = icon
      self.newChatTarget = newChatTarget
    }
  }

  public static let pinnedID = "pinned"
  public static let flatID = "all"

  public let id: String
  public let heading: Heading?
  public let items: [WorkspaceSidebarItem]
  public let customSection: CustomSection?
  public let orderKey: String

  public init(
    id: String, heading: Heading?, items: [WorkspaceSidebarItem], customSection: CustomSection? = nil,
    orderKey: String? = nil
  ) {
    self.id = id
    self.heading = heading
    self.items = items
    self.customSection = customSection
    self.orderKey = orderKey ?? id
  }

  init(noProject item: WorkspaceSidebarItem) {
    self.init(id: Self.noProjectID(item.id), heading: nil, items: [item])
  }

  public static func customSectionID(_ sectionID: UUID) -> String { "section:\(sectionID.uuidString)" }

  public static func noProjectID(_ workspaceID: UUID) -> String { "no-project:\(workspaceID.uuidString)" }

  public var isNoProject: Bool { items.first.map { id == Self.noProjectID($0.id) } ?? false }

  public static func groups(
    _ items: [WorkspaceSidebarItem],
    grouping: SidebarGrouping,
    pinnedIDs: [String],
    projects: [Project],
    defaultServerId: String,
    machineOrder: [String] = [],
    projectOrder: [String] = [],
    sections: [CustomSection] = [],
    membership: [UUID: UUID] = [:],
    machineGroup: (String) -> SidebarMachineGroup
  ) -> [SidebarWorkspaceGroup] {
    let pinned = SidebarPins.pinnedIDs(pinnedIDs, in: items)
    let pinnedItems = items.filter { pinned.contains($0.id.uuidString) }
    let unpinned = items.filter { !pinned.contains($0.id.uuidString) }
    let custom = customSectionGroups(unpinned, sections: sections, membership: membership)
    let sectioned = Set(custom.flatMap(\.items).map(\.id))
    let rest = unpinned.filter { !sectioned.contains($0.id) }
    let grouped: [SidebarWorkspaceGroup] =
      switch grouping {
      case .flat:
        [SidebarWorkspaceGroup(id: flatID, heading: nil, items: rest)]
      case .machine:
        machineGroups(rest, order: machineOrder, machineGroup: machineGroup)
      case .project:
        projectList(rest, projects: projects, defaultServerId: defaultServerId, order: projectOrder)
      }
    guard !pinnedItems.isEmpty else { return custom + grouped }
    return [SidebarWorkspaceGroup(id: pinnedID, heading: nil, items: pinnedItems)] + custom + grouped
  }

  private static func customSectionGroups(
    _ items: [WorkspaceSidebarItem], sections: [CustomSection], membership: [UUID: UUID]
  ) -> [SidebarWorkspaceGroup] {
    let members = Dictionary(grouping: items) { membership[$0.id] }
    return sections.map { section in
      SidebarWorkspaceGroup(
        id: customSectionID(section.id), heading: nil, items: members[section.id] ?? [], customSection: section)
    }
  }

  private static func machineGroups(
    _ items: [WorkspaceSidebarItem], order: [String], machineGroup: (String) -> SidebarMachineGroup
  ) -> [SidebarWorkspaceGroup] {
    let groups = grouping(
      items, by: { "machine:\(machineGroup($0.serverId).key)" }, orderKey: { machineGroup($0.serverId).orderKey }
    ) {
      machineGroup($0.serverId).heading
    }
    return ordered(groups.map(\.namingSharedMachine), by: order)
  }

  private var namingSharedMachine: SidebarWorkspaceGroup {
    guard var heading else { return self }
    heading.namesMachine = Set(items.map(\.serverId)).count == 1
    return SidebarWorkspaceGroup(id: id, heading: heading, items: items, orderKey: orderKey)
  }

  private static func projectList(
    _ items: [WorkspaceSidebarItem], projects: [Project], defaultServerId: String, order: [String]
  ) -> [SidebarWorkspaceGroup] {
    let loose = items.filter(\.hasNoProject).map(SidebarWorkspaceGroup.init(noProject:))
    let filed = items.filter { !$0.hasNoProject }
    return ordered(loose + projectGroups(filed, projects: projects, defaultServerId: defaultServerId), by: order)
  }

  private static func projectGroups(
    _ items: [WorkspaceSidebarItem], projects: [Project], defaultServerId: String
  ) -> [SidebarWorkspaceGroup] {
    let records = Dictionary(
      projects.map { ("\($0.serverId)/\($0.id)", $0) }, uniquingKeysWith: { first, _ in first })
    let groups = Dictionary(
      ProjectGroup.grouping(projects).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    func groupID(_ item: WorkspaceSidebarItem) -> String {
      records["\(item.serverId)/\(item.projectId)"].map(ProjectGroup.groupID(for:))
        ?? "project|\(item.serverId)|\(item.projectId.uuidString)"
    }
    func orderKey(_ item: WorkspaceSidebarItem) -> String {
      groups[groupID(item)]?.repoKey == nil ? item.projectId.uuidString : groupID(item)
    }
    return grouping(items, by: { "project:\(groupID($0))" }, orderKey: orderKey) { item in
      let group = groups[groupID(item)]
      let target =
        group?.member(on: defaultServerId).map(NewChatTarget.init)
        ?? NewChatTarget(serverId: item.serverId, projectId: item.projectId)
      return Heading(
        title: group?.name ?? "Unknown Project",
        icon: .system(EntitySystemSymbol.projectList),
        newChatTarget: target
      )
    }
  }

  static func ordered(_ groups: [SidebarWorkspaceGroup], by order: [String]) -> [SidebarWorkspaceGroup] {
    guard !order.isEmpty else { return groups }
    let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
    let ranks: [Int] = groups.map { rank[$0.orderKey] ?? ($0.isNoProject ? -1 : .max) }
    let positions = groups.indices.sorted { ranks[$0] != ranks[$1] ? ranks[$0] < ranks[$1] : $0 < $1 }
    return positions.map { groups[$0] }
  }

  static func grouping(
    _ items: [WorkspaceSidebarItem],
    by key: (WorkspaceSidebarItem) -> String,
    orderKey: (WorkspaceSidebarItem) -> String,
    heading: (WorkspaceSidebarItem) -> Heading
  ) -> [SidebarWorkspaceGroup] {
    var order: [String] = []
    var members: [String: [WorkspaceSidebarItem]] = [:]
    for item in items {
      let id = key(item)
      if members[id] == nil { order.append(id) }
      members[id, default: []].append(item)
    }
    return order.compactMap { id in
      guard let items = members[id], let first = items.first else { return nil }
      return SidebarWorkspaceGroup(id: id, heading: heading(first), items: items, orderKey: orderKey(first))
    }
  }
}

public enum SidebarRowSubtitle {
  public static let separator = " · "

  public static func text(_ subtitle: String, followingStatus: Bool) -> String {
    followingStatus ? separator + subtitle : subtitle
  }

  public static func make(
    details: [SidebarRowDetail], title: String, projectName: String?, branch: String?, handle: String?,
    groupNamesProject: Bool
  ) -> String? {
    var parts: [String] = []
    for detail in SidebarRowDetail.subtitleDetails where details.contains(detail) {
      let part: String? =
        switch detail {
        case .project: groupNamesProject ? nil : projectName
        case .branch: branch
        case .handle: handle == title ? nil : handle
        default: nil
        }
      guard let part, !part.isEmpty, !parts.contains(part) else { continue }
      parts.append(part)
    }
    return parts.isEmpty ? nil : parts.joined(separator: separator)
  }
}
