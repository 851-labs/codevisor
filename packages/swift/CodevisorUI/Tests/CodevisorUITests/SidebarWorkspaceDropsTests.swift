import CodevisorCore
import CoreGraphics
import Foundation
import Testing
@testable import CodevisorUI

struct SidebarWorkspaceDropsTests {
  private let studio = Project(id: UUID(), serverId: "studio", name: "codevisor")
  private let linux = Project(id: UUID(), serverId: "linux", name: "api")
  private let provolone = Project(id: UUID(), serverId: "studio", name: "provolone", isScratch: true)
  private let focus = CustomSection(id: UUID(), name: "Focus", position: "4000000000008")
  private let later = CustomSection(id: UUID(), name: "Later", position: "8000000000008")

  private func item(_ project: Project, parent: UUID? = nil) -> WorkspaceSidebarItem {
    WorkspaceSidebarItem(
      id: UUID(), serverId: project.serverId, projectId: project.id, routingChatIds: [],
      parent: parent.map { WorkspaceParentLink(workspaceId: $0, linkedAt: .distantPast, isQuiet: false) },
      hasNoProject: project.isScratch)
  }

  private func noProject(_ item: WorkspaceSidebarItem) -> String { SidebarWorkspaceGroup.noProjectID(item.id) }

  private func rows(
    _ items: [WorkspaceSidebarItem], _ grouping: SidebarGrouping = .flat, pinned: [UUID] = [],
    membership: [UUID: UUID] = [:], pinnedExpanded: Bool = true
  ) -> [SidebarRow] {
    let tree = SidebarWorkspaceTree(items, pinnedIDs: pinned.map(\.uuidString))
    let groups = SidebarWorkspaceGroup.groups(
      tree.roots, grouping: grouping, pinnedIDs: pinned.map(\.uuidString), projects: [studio, linux, provolone],
      defaultServerId: "studio", sections: [focus, later], membership: membership
    ) { serverId in
      SidebarMachineGroup(
        key: serverId, orderKey: serverId,
        heading: SidebarWorkspaceGroup.Heading(title: serverId, icon: .system("desktopcomputer")))
    }
    return SidebarRows.derive(
      SidebarRows.State(groups: groups, children: tree.children, expansion: .init(pinned: pinnedExpanded)))
  }

  private func stackedFrames(_ rows: [SidebarRow]) -> [SidebarRowID: CGRect] {
    Dictionary(
      uniqueKeysWithValues: rows.enumerated().map { index, row in
        (row.id, CGRect(x: 0, y: CGFloat(index) * 40, width: 200, height: 40))
      })
  }

  @Test("A sectioned workspace can drop at any spot in another section or in the list, never above the first header")
  func sectionedWorkspaceDropsAnywhere() throws {
    let (a, b, c, d, e) = (item(studio), item(studio), item(studio), item(studio), item(studio))
    let rows = rows([a, b, c, d, e], membership: [a.id: focus.id, b.id: later.id, c.id: later.id])
    let region = try #require(SidebarWorkspaceDrops.region(dragging: b.id, in: rows, grouping: .flat))

    #expect(
      region.slots.map(\.row) == [
        .section(.custom(focus.id)), .workspace(a.id), .section(.custom(later.id)), .workspace(b.id),
        .workspace(c.id), .section(.list), .workspace(d.id), .workspace(e.id),
      ])
    #expect(region.placement(insertingAt: 6, excluding: b.id) == SidebarPlacement(section: nil, after: d.id))
    #expect(region.placement(insertingAt: 2, excluding: b.id) == SidebarPlacement(section: focus.id, after: a.id))
    #expect(region.siblings(placing: b.id, at: SidebarPlacement(section: nil, after: d.id)) == [d.id, b.id, e.id])
    #expect(region.placement(dropping: b.id, below: []) == SidebarPlacement(section: focus.id, after: nil))
  }

  @Test("Hovering another section's header targets the header; hovering a gap targets that insertion line")
  func dragTargets() throws {
    let (a, b, d) = (item(studio), item(studio), item(studio))
    let rows = rows([a, b, d], membership: [a.id: focus.id, b.id: later.id])
    let region = try #require(SidebarWorkspaceDrops.region(dragging: b.id, in: rows, grouping: .flat))
    let frames = stackedFrames(rows)
    func target(atY y: CGFloat) -> SidebarItemDropTarget? {
      region.target(dragging: b.id, ghost: CGRect(x: 0, y: y - 20, width: 200, height: 40), frames: frames)
    }

    let listHeader = try #require(frames[.section(.list)])
    #expect(target(atY: listHeader.midY) == .header(.section(nil)))
    #expect(target(atY: frames[.workspace(d.id)]!.maxY - 1) == .insertion(5))
    #expect(target(atY: frames[.workspace(b.id)]!.midY) == nil)
    #expect(target(atY: frames[.section(.custom(later.id))]!.midY) == .insertion(2))
  }

  @Test(
    "In a grouped list a workspace reorders only within its own group; from a section it can drop on the list header")
  func groupedListKeepsGroups() throws {
    let (mac, box, sectioned) = (item(studio), item(linux), item(studio))
    let rows = rows([mac, box, sectioned], .machine, membership: [sectioned.id: focus.id])

    let fromList = try #require(SidebarWorkspaceDrops.region(dragging: mac.id, in: rows, grouping: .machine))
    let fromSection = try #require(SidebarWorkspaceDrops.region(dragging: sectioned.id, in: rows, grouping: .machine))

    #expect(fromList.slots.compactMap(\.itemID) == [sectioned.id, mac.id])
    #expect(fromSection.slots.compactMap(\.itemID) == [sectioned.id])
    #expect(fromSection.slots.last?.row == .section(.list))
  }

  @Test("A workspace with no project drops anywhere between the projects, and project workspaces stay in theirs")
  func noProjectWorkspacesDropBetweenProjects() throws {
    let (loose, other, first, second, sectioned) = (
      item(provolone), item(provolone), item(studio), item(linux), item(studio)
    )
    let rows = rows([loose, other, first, second, sectioned], .project, membership: [sectioned.id: focus.id])
    let groups = rows.compactMap(\.groupID)
    let fromLoose = try #require(SidebarWorkspaceDrops.region(dragging: loose.id, in: rows, grouping: .project))
    let fromProject = try #require(SidebarWorkspaceDrops.region(dragging: first.id, in: rows, grouping: .project))
    let fromSection = try #require(SidebarWorkspaceDrops.region(dragging: sectioned.id, in: rows, grouping: .project))
    func above(_ row: SidebarRowID) -> [SidebarRowID] { rows.map(\.id).prefix { $0 != row }.map(\.self) }

    let between = SidebarItemDrop.arrange([noProject(other), groups[0], noProject(loose), groups[1]])
    #expect(fromLoose.drop(loose.id, below: above(.group(groups[1]))) == between)
    #expect(
      fromLoose.drop(loose.id, below: above(.workspace(first.id)))
        == .arrange([noProject(other), noProject(loose)] + groups))
    #expect(fromLoose.drop(loose.id, below: above(.workspace(other.id))) == nil)
    #expect(fromProject.slots.compactMap(\.itemID) == [sectioned.id, first.id])
    #expect(fromSection.slots.compactMap(\.itemID) == [sectioned.id])
  }

  @Test("A pinned or sectioned workspace with no project drops between projects, and can go back to its section")
  func noProjectWorkspacesCrossSections() throws {
    let (loose, filed, sectioned) = (item(provolone), item(studio), item(provolone))
    let rows = rows([loose, filed, sectioned], .project, membership: [sectioned.id: focus.id])
    let project = try #require(rows.compactMap(\.groupID).first)
    let fromSection = try #require(
      SidebarWorkspaceDrops.region(dragging: sectioned.id, in: rows, grouping: .project))
    let fromList = try #require(SidebarWorkspaceDrops.region(dragging: loose.id, in: rows, grouping: .project))

    #expect(
      fromSection.drop(sectioned.id, below: rows.map(\.id))
        == .arrange([noProject(loose), project, noProject(sectioned)]))
    #expect(
      fromList.drop(loose.id, below: [.section(.custom(focus.id)), .workspace(sectioned.id)])
        == .place(SidebarPlacement(section: focus.id, after: sectioned.id), siblings: [sectioned.id, loose.id]))
  }

  @Test("Outside the project list, workspaces with no project keep the shared workspace order")
  func noProjectWorkspacesInAFlatList() throws {
    let (loose, filed) = (item(provolone), item(studio))
    let rows = rows([loose, filed])
    let region = try #require(SidebarWorkspaceDrops.region(dragging: loose.id, in: rows, grouping: .flat))

    #expect(
      region.drop(loose.id, below: rows.map(\.id))
        == .place(SidebarPlacement(section: nil, after: filed.id), siblings: [filed.id, loose.id]))
  }

  @Test("A project moves past a workspace with no project as one block")
  func projectBlocksMovePastLooseWorkspaces() throws {
    let (loose, filed) = (item(provolone), item(studio))
    let rows = rows([loose, filed], .project)
    let project = try #require(rows.compactMap(\.groupID).first)
    let blocks = try #require(SidebarWorkspaceDrops.blocks(dragging: .group(project), in: rows))

    #expect(blocks.target(dragging: .group(project), midY: 0, frames: stackedFrames(rows)) == 0)
    #expect(
      SidebarWorkspaceDrops.arrangement(moving: .group(project), to: 0, in: blocks) == [project, noProject(loose)])
  }

  @Test("Moving a workspace to the top of its project draws the line in that project, not over the rows above it")
  func insertionLineStaysInTheProject() throws {
    let (loose, first, second) = (item(provolone), item(studio), item(studio))
    let rows = rows([loose, first, second], .project)
    let frames = stackedFrames(rows)
    let region = try #require(SidebarWorkspaceDrops.region(dragging: second.id, in: rows, grouping: .project))
    let top = try #require(frames[.workspace(first.id)])
    let target = region.target(dragging: second.id, ghost: top.offsetBy(dx: 0, dy: -10), frames: frames)
    guard case let .insertion(index) = target else {
      Issue.record("Expected an insertion, got \(String(describing: target))")
      return
    }

    #expect(region.insertionLine(at: index, dragging: second.id, frames: frames)?.minY == top.minY - 1)
  }

  @Test("Pinned workspaces can move to a custom section or the list, and list workspaces can join the pins")
  func crossPinnedBoundary() throws {
    let (pin, filed, loose) = (item(studio), item(studio), item(studio))
    let rows = rows([pin, filed, loose], pinned: [pin.id], membership: [pin.id: later.id, filed.id: focus.id])
    let pinned = try #require(SidebarWorkspaceDrops.region(dragging: pin.id, in: rows, grouping: .flat))
    let list = try #require(SidebarWorkspaceDrops.region(dragging: loose.id, in: rows, grouping: .flat))
    let aboveList = rows.prefix { $0.id != .workspace(loose.id) }.map(\.id)

    #expect(pinned.placement(dropping: pin.id, below: aboveList) == SidebarPlacement(section: nil, after: nil))
    #expect(
      pinned.placement(dropping: pin.id, below: [.section(.pinned), .section(.custom(focus.id))])
        == SidebarPlacement(section: focus.id, after: nil))
    let intoPins = try #require(list.placement(dropping: loose.id, below: [.section(.pinned), .workspace(pin.id)]))
    #expect(intoPins.destination == .pinned)
    #expect(list.siblings(placing: loose.id, at: intoPins) == [pin.id, loose.id])
  }

  @Test("Pinned and list headers are distinct drop targets, including when Pinned is collapsed")
  func pinnedHeaders() throws {
    let (pin, loose) = (item(studio), item(studio))
    let expanded = rows([pin, loose], pinned: [pin.id])
    let pinned = try #require(SidebarWorkspaceDrops.region(dragging: pin.id, in: expanded, grouping: .flat))
    let frames = stackedFrames(expanded)
    let listHeader = try #require(frames[.section(.list)])
    #expect(pinned.target(dragging: pin.id, ghost: listHeader, frames: frames) == .header(.section(nil)))

    let collapsed = rows([pin, loose], pinned: [pin.id], pinnedExpanded: false)
    let list = try #require(SidebarWorkspaceDrops.region(dragging: loose.id, in: collapsed, grouping: .flat))
    let collapsedFrames = stackedFrames(collapsed)
    let header = try #require(collapsedFrames[.section(.pinned)])
    #expect(list.target(dragging: loose.id, ghost: header, frames: collapsedFrames) == .header(.pinned))
  }

  @Test("Reordering pins keeps them pinned and excludes the main list from their order")
  func reorderPins() throws {
    let (first, second, loose) = (item(studio), item(studio), item(studio))
    let rows = rows([first, second, loose], pinned: [first.id, second.id])
    let region = try #require(SidebarWorkspaceDrops.region(dragging: second.id, in: rows, grouping: .flat))
    let placement = try #require(region.placement(dropping: second.id, below: [.section(.pinned)]))

    #expect(placement == SidebarPlacement(destination: .pinned, after: nil))
    #expect(region.siblings(placing: second.id, at: placement) == [second.id, first.id])
  }

  @MainActor
  @Test("Pinning preserves membership until a drop outside Pinned chooses a new section or clears it")
  func pinAndSectionMembership() {
    let preferences = ClientPreferences()
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()), settings: AppSettingsModel(store: InMemoryStore()),
      preferences: preferences)
    let sections = environment.workspaceSections
    let original = sections.create(name: "Original")
    let target = sections.create(name: "Target")
    let (pin, moved) = (item(studio), item(studio))
    let key = SidebarPreferenceKey.pinnedWorkspaces
    preferences.set([pin.id.uuidString], forKey: key)
    sections.move(moved.id, to: original.id)

    let placement = SidebarPlacement(destination: .pinned, after: pin.id)
    environment.placeWorkspace(moved.id, at: placement, among: [pin.id, moved.id], movingSection: true)
    #expect(preferences.value(forKey: key, default: [String]()) == [pin.id.uuidString, moved.id.uuidString])
    #expect(sections.membership[moved.id] == original.id)

    environment.moveWorkspace(moved.id, to: .section(target.id))
    #expect(preferences.value(forKey: key, default: [String]()) == [pin.id.uuidString])
    #expect(sections.membership[moved.id] == target.id)

    environment.moveWorkspace(moved.id, to: .pinned)
    environment.moveWorkspace(moved.id, to: .section(nil))
    #expect(preferences.value(forKey: key, default: [String]()) == [pin.id.uuidString])
    #expect(sections.membership[moved.id] == nil)
  }

  @Test("Nested workspaces reorder only among siblings")
  func nestedStayPut() throws {
    let (pin, parent) = (item(studio), item(studio))
    let (childA, childB) = (item(studio, parent: parent.id), item(studio, parent: parent.id))
    let rows = rows([pin, parent, childA, childB], pinned: [pin.id])
    let nested = try #require(SidebarWorkspaceDrops.region(dragging: childB.id, in: rows, grouping: .flat))

    #expect(!nested.movesSections)
    #expect(nested.slots.compactMap(\.itemID) == [childA.id, childB.id])
    #expect(
      nested.siblings(placing: childB.id, at: SidebarPlacement(section: nil, after: nil)) == [childB.id, childA.id])
  }

  @Test("A section header moves as one block with its workspaces")
  func sectionBlocks() throws {
    let (a, b) = (item(studio), item(studio))
    let rows = rows([a, b], membership: [a.id: focus.id, b.id: later.id])
    let blocks = try #require(SidebarWorkspaceDrops.blocks(dragging: .section(.custom(later.id)), in: rows))
    let frames = stackedFrames(rows)

    #expect(blocks.headers == [.section(.custom(focus.id)), .section(.custom(later.id))])
    #expect(blocks.target(dragging: .section(.custom(later.id)), midY: 0, frames: frames) == 0)
    #expect(
      blocks.target(dragging: .section(.custom(later.id)), midY: frames[.workspace(b.id)]!.midY, frames: frames) == nil)
  }
}
