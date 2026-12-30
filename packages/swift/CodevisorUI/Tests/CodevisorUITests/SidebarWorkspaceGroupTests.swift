import CodevisorCore
import Foundation
import Testing
@testable import CodevisorUI

struct SidebarWorkspaceGroupTests {
  private let studio = Project(id: UUID(), serverId: "studio", name: "codevisor", repoKey: "github.com/acme/codevisor")
  private let linux = Project(id: UUID(), serverId: "linux", name: "api")
  private let provolone = Project(id: UUID(), serverId: "studio", name: "provolone", isScratch: true)
  private let gouda = Project(id: UUID(), serverId: "linux", name: "gouda", isScratch: true)

  private func item(_ project: Project) -> WorkspaceSidebarItem {
    WorkspaceSidebarItem(
      id: UUID(), serverId: project.serverId, projectId: project.id, routingChatIds: [],
      hasNoProject: project.isScratch)
  }

  private func groups(
    _ items: [WorkspaceSidebarItem], _ grouping: SidebarGrouping, pinned: [UUID] = [],
    machineOrder: [String] = [], projectOrder: [String] = []
  )
    -> [SidebarWorkspaceGroup]
  {
    SidebarWorkspaceGroup.groups(
      items, grouping: grouping, pinnedIDs: pinned.map(\.uuidString), projects: [studio, linux, provolone, gouda],
      defaultServerId: "studio", machineOrder: machineOrder, projectOrder: projectOrder, machineGroup: machineGroup)
  }

  private func machineGroup(_ serverId: String) -> SidebarMachineGroup {
    let key = serverId.hasPrefix("tart-") ? "sandbox-profile:tart" : serverId
    return SidebarMachineGroup(
      key: key, orderKey: "server-\(key)",
      heading: SidebarWorkspaceGroup.Heading(title: key, icon: .system("desktopcomputer")))
  }

  @Test func pinnedWorkspacesLeaveTheirGroupAndLeadTheList() {
    let first = item(studio)
    let second = item(linux)
    let third = item(studio)
    let result = groups([first, second, third], .project, pinned: [second.id])
    #expect(result.map(\.id).first == SidebarWorkspaceGroup.pinnedID)
    #expect(result[0].items.map(\.id) == [second.id])
    #expect(result.dropFirst().map { $0.items.map(\.id) } == [[first.id, third.id]])
    #expect(result.dropFirst().map(\.heading?.title) == ["codevisor"])
  }

  @Test func groupsKeepFirstAppearanceOrder() {
    let items = [item(linux), item(studio), item(linux)]
    let result = groups(items, .machine)
    #expect(result.map(\.heading?.title) == ["linux", "studio"])
    #expect(result[0].items.map(\.id) == [items[0].id, items[2].id])
  }

  @Test("Machines sharing a group share one heading, which names the machine only while it holds just one")
  func sharedMachineGroups() {
    let first = Project(id: UUID(), serverId: "tart-1", name: "codevisor")
    let second = Project(id: UUID(), serverId: "tart-2", name: "codevisor")
    let items = [item(first), item(studio), item(second)]

    let result = groups(items, .machine)
    let alone = groups([item(first), item(studio)], .machine)

    #expect(result.map(\.id) == ["machine:sandbox-profile:tart", "machine:studio"])
    #expect(result[0].items.map(\.id) == [items[0].id, items[2].id])
    #expect(result.map(\.heading?.namesMachine) == [false, true])
    #expect(alone.map(\.heading?.namesMachine) == [true, true])
    #expect(groups(items, .project).allSatisfy { $0.heading?.namesMachine == false })
  }

  @Test("Machines follow the saved order by their server identity, and unknown ones keep their place after it")
  func machinesFollowSavedOrder() {
    let mini = Project(id: UUID(), serverId: "mini", name: "bots")
    let items = [item(linux), item(studio), item(mini)]

    let result = groups(items, .machine, machineOrder: ["server-mini", "server-gone", "server-studio"])

    #expect(result.map(\.heading?.title) == ["mini", "studio", "linux"])
    #expect(groups(items, .project, machineOrder: ["server-studio"]).map(\.id) == groups(items, .project).map(\.id))
  }

  @Test("Projects follow the saved order by repository, or by project id when they have no repository")
  func projectsFollowSavedOrder() {
    let items = [item(studio), item(linux)]
    let natural = groups(items, .project)
    let keys = natural.map(\.orderKey)

    let result = groups(items, .project, projectOrder: ["gone"] + keys.reversed())

    #expect(result.map(\.id) == natural.map(\.id).reversed())
    #expect(keys == ["repo|github.com/acme/codevisor", linux.id.uuidString])
    #expect(groups(items, .machine, projectOrder: keys.reversed()).map(\.id) == groups(items, .machine).map(\.id))
  }

  @Test("Workspaces with no project lead the project list without a heading until the saved order places them")
  func noProjectWorkspacesHaveNoHeading() {
    let items = [item(studio), item(provolone), item(linux), item(gouda)]
    let placed = SidebarWorkspaceGroup.noProjectID(items[1].id)

    let natural = groups(items, .project)
    let arranged = groups(items, .project, projectOrder: [linux.id.uuidString, placed])

    #expect(natural.map(\.heading?.title) == [nil, nil, "codevisor", "api"])
    #expect(natural.prefix(2).map { $0.items.map(\.id) } == [[items[1].id], [items[3].id]])
    #expect(arranged.map(\.heading?.title) == [nil, "api", nil, "codevisor"])
    #expect(arranged.map { $0.items.map(\.id) } == [[items[3].id], [items[2].id], [items[1].id], [items[0].id]])
  }

  @Test("Moving a shown group keeps hidden ones where they were saved and adds new ones after them")
  func savedOrderKeepsHiddenGroupsInPlace() {
    #expect(SidebarListOrder.arranging(["c", "a"], in: ["a", "b", "c"]) == ["c", "b", "a"])
    #expect(SidebarListOrder.arranging(["d", "a"], in: ["a", "a"]) == ["d", "a"])
  }

  @MainActor
  @Test("Dropping a pinned workspace between projects unpins it and saves one order for projects and workspaces")
  func arrangingSavesOneOrder() {
    let preferences = ClientPreferences()
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()), settings: AppSettingsModel(store: InMemoryStore()),
      preferences: preferences)
    let items = [item(studio), item(provolone), item(linux)]
    let shown = groups(items, .project)
    let loose = SidebarWorkspaceGroup.noProjectID(items[1].id)
    preferences.set([items[1].id.uuidString], forKey: SidebarPreferenceKey.pinnedWorkspaces)
    let order = SidebarListOrder(
      environment: environment, grouping: .project, orderKeys: SidebarWorkspaceGroup.orderKeys(shown))

    order.commit(.arrange([shown[1].id, loose, shown[2].id]), of: items[1].id, movesSections: true)

    #expect(preferences.value(forKey: SidebarPreferenceKey.pinnedWorkspaces, default: ["unset"]) == [])
    #expect(
      preferences.value(forKey: SidebarPreferenceKey.projectOrder, default: [String]())
        == ["repo|github.com/acme/codevisor", loose, linux.id.uuidString])
  }

  @Test func flatGroupingHasNoHeadingAndNoPinnedGroupWithoutPins() {
    let items = [item(studio), item(linux)]
    let result = groups(items, .flat)
    #expect(result.count == 1)
    #expect(result[0].heading == nil)
    #expect(result[0].items.map(\.id) == items.map(\.id))
  }

  @Test func subtitleDropsTheProjectAGroupHeadingAlreadyNames() {
    let details: [SidebarRowDetail] = [.project, .branch]
    #expect(
      SidebarRowSubtitle.make(
        details: details, title: "Fix login", projectName: "api", branch: "main", handle: nil,
        groupNamesProject: false)
        == "api · main")
    #expect(
      SidebarRowSubtitle.make(
        details: details, title: "Fix login", projectName: "api", branch: "main", handle: nil,
        groupNamesProject: true)
        == "main")
    #expect(
      SidebarRowSubtitle.make(
        details: [.machine], title: "Fix login", projectName: "api", branch: "main", handle: nil,
        groupNamesProject: false)
        == nil)
    #expect(
      SidebarRowSubtitle.make(
        details: [.branch, .handle], title: "Fix login", projectName: "api", branch: "main",
        handle: "emmer", groupNamesProject: false)
        == "main · emmer")
  }

  @Test func subtitleDropsAHandleTheTitleAlreadyNames() {
    #expect(
      SidebarRowSubtitle.make(
        details: [.branch, .handle], title: "emmer", projectName: "api", branch: "codevisor/emmer",
        handle: "emmer", groupNamesProject: false)
        == "codevisor/emmer")
  }

  @MainActor @Test func unsetRowDetailsFollowTheDefaultsAndSetOnesKeepTheirValue() {
    let preferences = ClientPreferences()
    #expect(preferences.sidebarRowDetails == [.pullRequest, .machine, .status, .project, .handle])
    preferences.setSidebarRowDetail(.branch, shown: true)
    preferences.setSidebarRowDetail(.project, shown: false)
    #expect(preferences.sidebarRowDetails == [.pullRequest, .machine, .status, .branch, .handle])
  }

  @MainActor @Test func handleInheritsWorktreeVisibilityUntilChanged() {
    let preferences = ClientPreferences()
    preferences.set(["project", "worktree"], forKey: SidebarRowDetail.legacyPreferenceKey)
    #expect(preferences.sidebarRowDetails == [.project, .handle])
    preferences.set(false, forKey: "sidebar.rowDetail.worktree")
    #expect(preferences.sidebarRowDetails == [.project])
    preferences.setSidebarRowDetail(.handle, shown: true)
    #expect(preferences.sidebarRowDetails == [.project, .handle])
  }

  @MainActor @Test func rowDetailsKeepTheLegacyListUntilEachDetailIsSetOnItsOwn() {
    let preferences = ClientPreferences()
    preferences.set([SidebarRowDetail.project], forKey: SidebarRowDetail.legacyPreferenceKey)
    #expect(preferences.sidebarRowDetails == [.project])
    preferences.setSidebarRowDetail(.project, shown: false)
    preferences.setSidebarRowDetail(.handle, shown: true)
    #expect(preferences.sidebarRowDetails == [.handle])
  }
}
