import CodevisorClient
import CodevisorCore
import CodevisorUI
import SwiftUI

struct SidebarWorkspaceSection: View, Equatable {
  struct Actions {
    let activate: @MainActor (SidebarWorkspaceListItem) -> Void
    let commands: WorkspaceRowCommands
  }

  let item: WorkspaceSidebarItem
  let store: SessionStore?
  let grouping: SidebarGrouping
  let rowDetails: [SidebarRowDetail]
  let selection: SelectionMarkers<SidebarRowID>
  let activeWorkspace: SelectionMarkers<UUID>
  let isPinned: Bool
  let headingNamesMachine: Bool
  let isReordering: Bool
  let sectionPlacement: WorkspaceSectionPlacement?
  let sections: [CustomSection]
  let actions: Actions
  @Environment(AppEnvironment.self) private var environment

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.item == rhs.item && lhs.store === rhs.store && lhs.grouping == rhs.grouping
      && lhs.rowDetails == rhs.rowDetails && lhs.selection === rhs.selection
      && lhs.activeWorkspace === rhs.activeWorkspace && lhs.isPinned == rhs.isPinned
      && lhs.headingNamesMachine == rhs.headingNamesMachine && lhs.isReordering == rhs.isReordering
      && lhs.sectionPlacement == rhs.sectionPlacement
      && lhs.sections == rhs.sections
  }

  var body: some View {
    let content = SidebarRowContent(environment: environment, store: store, grouping: grouping, rowDetails: rowDetails)
    if let listItem = content.listItem(for: item, includingArchived: true) {
      let workspace = listItem.workspace
      let status = SidebarRowStatusSource(environment: environment, store: store).status(of: item)
      SidebarWorkspaceRow(
        details: content.details(
          for: listItem, isPinned: isPinned, headingNamesMachine: headingNamesMachine, status: status),
        store: store,
        isSelected: selection.isSelected(.workspace(item.id)),
        isReordering: isReordering,
        onActivate: { actions.activate(listItem) },
        lifecycle: .active(
          actions.commands.actions(
            for: item, workspace: workspace, isPinned: isPinned, sectionPlacement: sectionPlacement,
            isActiveWorkspace: activeWorkspace.isSelected(item.id)))
      )
    }
  }
}

@MainActor
struct SidebarRowContent {
  let environment: AppEnvironment
  let store: SessionStore?
  let grouping: SidebarGrouping
  let rowDetails: [SidebarRowDetail]

  private var list: ProjectListModel { environment.projectList }

  func listItem(for item: WorkspaceSidebarItem, includingArchived: Bool = false) -> SidebarWorkspaceListItem? {
    guard let workspace = environment.navigationStore.workspaceEntries.entry(item.id).workspace,
      includingArchived || !workspace.isArchived
    else { return nil }
    return SidebarWorkspaceListItem(workspace: workspace, routingSession: routingSession(for: item))
  }

  func routingSession(for item: WorkspaceSidebarItem) -> ChatSession? {
    list.mainChat(of: item)
  }

  func icon(for item: SidebarWorkspaceListItem, isQuiet: Bool = false) -> SidebarWorkspaceIcon {
    if let chat = item.routingSession { return .chat(chat, isQuiet: isQuiet) }
    guard environment.machines.sandboxPower(forMachineId: item.workspace.serverId) == nil else { return .workspace }
    return item.workspace.allPanes.contains { $0.terminalAgentStatus == .working } ? .workingTerminal : .workspace
  }

  func details(
    for item: SidebarWorkspaceListItem, isPinned: Bool, headingNamesMachine: Bool, isQuiet: Bool = false,
    status: SidebarRowStatus? = nil
  ) -> WorkspaceRowDetails {
    let workspace = item.workspace
    return WorkspaceRowDetails(
      name: workspace.name,
      subtitle: subtitle(for: workspace, isPinned: isPinned),
      status: status,
      showsStatusLabel: rowDetails.contains(.status),
      icon: icon(for: item, isQuiet: isQuiet),
      pullRequest: pullRequest(for: workspace),
      machine: headingNamesMachine ? nil : machine(onServer: workspace.serverId)
    )
  }

  func details(for chat: ChatSession, status: SidebarRowStatus?) -> WorkspaceRowDetails {
    let checkout = environment.navigationStore.projection.checkout(for: chat)
    return WorkspaceRowDetails(
      name: chat.title,
      subtitle: SidebarRowSubtitle.make(
        details: rowDetails,
        title: chat.title,
        projectName: projectName(onServer: chat.serverId, projectId: chat.projectId),
        branch: checkout?.git.flatMap(SidebarGitLookups.head(of:)),
        handle: environment.navigationStore.projection.handle(for: chat),
        groupNamesProject: false
      ),
      status: status,
      showsStatusLabel: rowDetails.contains(.status),
      icon: .chat(chat, isQuiet: chat.createdByAgent != nil),
      pullRequest: rowDetails.contains(.pullRequest) ? checkout?.git?.pullRequest : nil,
      machine: machine(onServer: chat.serverId)
    )
  }

  func subtitle(for workspace: Workspace, isPinned: Bool) -> String? {
    SidebarRowSubtitle.make(
      details: rowDetails,
      title: workspace.name,
      projectName: projectName(onServer: workspace.serverId, projectId: workspace.projectId),
      branch: store?.gitLookups.branch(for: workspace),
      handle: workspace.handle,
      groupNamesProject: grouping == .project && isUnderGroupHeading(workspace, isPinned: isPinned)
    )
  }

  func projectName(onServer serverId: String, projectId: UUID) -> String? {
    list.projectGroups.name(ofProject: projectId, onServer: serverId)
  }

  func pullRequest(for workspace: Workspace) -> ServerGitPullRequest? {
    rowDetails.contains(.pullRequest) ? store?.gitLookups.pullRequest(for: workspace) : nil
  }

  func machine(onServer serverId: String) -> SidebarRowMachine? {
    guard rowDetails.contains(.machine), let machine = environment.machines.machine(for: serverId) else { return nil }
    return SidebarRowMachine(name: Self.machineName(machine), systemImage: machine.icon.systemImage)
  }

  func machineName(forServer serverId: String) -> String? {
    environment.machines.machine(for: serverId).map(Self.machineName)
  }

  static func machineName(_ machine: CodevisorMachine) -> String {
    machine.isLocal ? "This Mac" : machine.name
  }

  private func isUnderGroupHeading(_ workspace: Workspace, isPinned: Bool) -> Bool {
    !workspace.isArchived && !isPinned
  }
}
