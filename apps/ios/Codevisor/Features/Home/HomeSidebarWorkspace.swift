import CodevisorCore
import CodevisorUI
import Foundation
import UIKit

struct HomeSidebarWorkspace: Identifiable, Equatable {
  let id: UUID
  let serverId: String
  let name: String
  let anchorSessionId: UUID?
  var subtitle: String? = nil
  var rowStatus: SidebarRowStatus? = nil
  var showsStatusLabel = false
  var machine: SidebarRowMachine? = nil
  var pullRequest: ServerGitPullRequest? = nil
  var leadingRow: HomeSidebarTabRow? = nil
  var primaryRowId: UUID? = nil
  var isPinned = false
  var canPin = true
  var isArchived = false
  var hasNoProject = false
  var sectionSlot: WorkspaceSectionPlacement? = nil
  let rows: [HomeSidebarTabRow]
  var children: [HomeSidebarWorkspace] = []

  var displayName: String { name.isEmpty ? "Workspace" : name }

  var details: HomeSidebarRowDetails {
    HomeSidebarRowDetails(
      title: displayName, serverId: serverId, subtitle: subtitle, rowStatus: rowStatus,
      showsStatusLabel: showsStatusLabel, machine: machine, pullRequest: pullRequest, leadingRow: leadingRow,
      attention: status, isArchived: isArchived)
  }

  var status: HomeSessionStatus { rows.map(\.status).min() ?? .idle }

  var nestedRows: [HomeSidebarTabRow] {
    guard rows.contains(where: \.isMainChat) else { return rows.count > 1 ? rows : [] }
    return rows.filter { !$0.isMainChat }
  }

  var subtree: [HomeSidebarWorkspace] { [self] + children.flatMap(\.subtree) }

  var mainChatRow: HomeSidebarTabRow? {
    rows.first(where: \.isMainChat)
  }

  var primaryRow: HomeSidebarTabRow? {
    mainChatRow ?? rows.first { $0.id == primaryRowId } ?? rows.first
  }

  var workspace: HomeSidebarWorkspaceRef {
    HomeSidebarWorkspaceRef(id: id, serverId: serverId, anchorSessionId: anchorSessionId)
  }

  func placed(in slot: WorkspaceSectionPlacement) -> Self {
    var placed = self
    placed.sectionSlot = slot
    return placed
  }
}

struct HomeSidebarWorkspaceRef: Equatable {
  let id: UUID
  let serverId: String
  let anchorSessionId: UUID?
}

struct HomeSidebarTabRow: Identifiable, Equatable {
  enum Icon: Equatable {
    case chat(harnessId: String, fallbackSymbolName: String)
    case terminal
    case browser(favicon: String?)
    case plugin(pluginId: String)
    case document
    case screenSharing
    case simulator
    case review
    case subagent(harnessId: String)
    case transcript
    case newTab
  }

  let id: UUID
  let title: String
  let icon: Icon
  let status: HomeSessionStatus
  let chatSessionId: UUID?
  var tabId: UUID? = nil
  var isMainChat = false
  var isUnread = false
}

struct HomeSidebarPreferences: Equatable {
  var grouping = SidebarGrouping.flat
  var pinnedIDs: [String] = []
  var machineOrder: [String] = []
  var projectOrder: [String] = []
  var rowDetails = SidebarRowDetail.defaults
  var archivedLimit = sidebarArchivedPageSize
}

struct HomeSidebarContent: Equatable {
  enum Placement: Equatable {
    case pinned
    case list(SidebarWorkspaceGroup.Heading?)
    case archived

    var heading: SidebarWorkspaceGroup.Heading? {
      guard case let .list(heading) = self else { return nil }
      return heading
    }
  }

  struct Group: Identifiable, Equatable {
    let id: String
    let heading: SidebarWorkspaceGroup.Heading?
    let workspaces: [HomeSidebarWorkspace]
    let orderKey: String
    let isNoProject: Bool
  }

  struct SectionGroup: Identifiable, Equatable {
    let section: CustomSection
    let workspaces: [HomeSidebarWorkspace]

    var id: UUID { section.id }
    var collapseID: String { SidebarWorkspaceGroup.customSectionID(section.id) }
  }

  struct BotSectionGroup: Identifiable, Equatable {
    let section: CustomSection
    let bots: [HomeSidebarBot]

    var id: UUID { section.id }
    var collapseID: String { SidebarWorkspaceGroup.customSectionID(section.id) }
  }

  var grouping = SidebarGrouping.flat
  var pinned: [HomeSidebarWorkspace] = []
  var sections: [SectionGroup] = []
  var groups: [Group] = []
  var archived: [HomeSidebarWorkspace] = []
  var archivedCount = 0
  var bots: [HomeSidebarBot] = []
  var archivedBots: [HomeSidebarBot] = []
  var botSections: [CustomSection] = []
  var canCreateBots = false

  var listTitle: String { grouping.listTitle }

  var orderKeys: [String: String] {
    Dictionary(groups.map { ($0.id, $0.orderKey) }, uniquingKeysWith: { first, _ in first })
  }

  var showsBots: Bool { !bots.isEmpty || canCreateBots }

  var hasBots: Bool { !bots.isEmpty || !archivedBots.isEmpty }

  var customSections: [CustomSection] { sections.map(\.section) }

  var unsectionedBots: [HomeSidebarBot] { bots.filter { $0.sectionID == nil } }

  var botSectionGroups: [BotSectionGroup] {
    botSections.map { section in BotSectionGroup(section: section, bots: bots.filter { $0.sectionID == section.id }) }
  }

  var listedWorkspaces: [HomeSidebarWorkspace] {
    pinned + sections.flatMap(\.workspaces) + groups.flatMap(\.workspaces)
  }

  var layout: [UUID] {
    (unsectionedBots + botSectionGroups.flatMap(\.bots)).map(\.id)
      + listedWorkspaces.flatMap(\.subtree).map(\.id)
      + archivedBots.map(\.id) + archived.map(\.id)
  }

  private var openWorkspaces: [HomeSidebarWorkspace] {
    bots.compactMap(\.home) + listedWorkspaces.flatMap(\.subtree)
  }

  func mode(owning selection: HomeSidebarSelection) -> SidebarMode? {
    switch selection {
    case .bot:
      return .bots
    case let .workspace(id, _):
      if botWorkspaceIDs.contains(id) { return .bots }
      return workspace(id) != nil || archived.contains { $0.id == id } ? .code : nil
    }
  }

  private var botWorkspaceIDs: Set<UUID> {
    let bots = bots + archivedBots
    return Set(bots.compactMap(\.home?.id))
  }

  func bot(_ id: UUID) -> HomeSidebarBot? {
    bots.first { $0.id == id }
  }

  func workspace(_ id: UUID) -> HomeSidebarWorkspace? {
    openWorkspaces.first { $0.id == id }
  }

  func row(_ id: UUID) -> (HomeSidebarTabRow, HomeSidebarWorkspace)? {
    for workspace in openWorkspaces {
      if let row = workspace.rows.first(where: { $0.id == id }) { return (row, workspace) }
    }
    return nil
  }

  static func nesting(
    _ item: WorkspaceSidebarItem, children: [UUID: [WorkspaceSidebarItem]],
    build: (WorkspaceSidebarItem) -> HomeSidebarWorkspace?
  ) -> HomeSidebarWorkspace? {
    guard var workspace = build(item) else { return nil }
    workspace.hasNoProject = item.hasNoProject
    workspace.children = (children[item.id] ?? []).compactMap { nesting($0, children: children, build: build) }
    return workspace
  }

  @MainActor
  static func make(
    listed: [WorkspaceSidebarItem],
    children: [UUID: [WorkspaceSidebarItem]] = [:],
    archived: [WorkspaceSidebarItem],
    preferences: HomeSidebarPreferences,
    projects: [Project],
    defaultServerId: String,
    sections: [CustomSection] = [],
    membership: [UUID: UUID] = [:],
    machineGroup: (String) -> SidebarMachineGroup,
    workspace: (WorkspaceSidebarItem, Placement) -> HomeSidebarWorkspace?
  ) -> HomeSidebarContent {
    let groups = SidebarWorkspaceGroup.groups(
      listed, grouping: preferences.grouping, pinnedIDs: preferences.pinnedIDs, projects: projects,
      defaultServerId: defaultServerId, machineOrder: preferences.machineOrder,
      projectOrder: preferences.projectOrder, sections: sections, membership: membership, machineGroup: machineGroup
    )
    var content = HomeSidebarContent(grouping: preferences.grouping)
    for group in groups {
      let workspaces = group.items.compactMap { item in
        nesting(item, children: children) { workspace($0, placement(of: group)) }
      }
      if group.id == SidebarWorkspaceGroup.pinnedID {
        content.pinned = workspaces.map { $0.placed(in: pinnedPlacement(of: $0.id, membership: membership)) }
      } else if let section = group.customSection {
        content.sections.append(
          SectionGroup(section: section, workspaces: workspaces.map { $0.placed(in: .section(section.id)) }))
      } else {
        content.groups.append(
          Group(
            id: group.id, heading: group.heading, workspaces: workspaces.map { $0.placed(in: .unsectioned) },
            orderKey: group.orderKey, isNoProject: group.isNoProject))
      }
    }
    let archivedWorkspaces = archived.compactMap { workspace($0, .archived) }
    content.archived = Array(archivedWorkspaces.prefix(preferences.archivedLimit))
    content.archivedCount = archivedWorkspaces.count
    return content
  }

  private static func pinnedPlacement(of id: UUID, membership: [UUID: UUID]) -> WorkspaceSectionPlacement {
    membership[id].map(WorkspaceSectionPlacement.section) ?? .unsectioned
  }

  private static func placement(of group: SidebarWorkspaceGroup) -> Placement {
    group.id == SidebarWorkspaceGroup.pinnedID ? .pinned : .list(group.heading)
  }
}
