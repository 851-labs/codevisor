import CodevisorCore
import CodevisorUI
import Foundation

enum HomeSidebarOutlineMove {
  case bot(Bot, SidebarPlacement)
  case workspace(UUID, SidebarItemDrop, movesSections: Bool)
  case nested(HomeSidebarListEntry.Move)
  case section(UUID, toIndex: Int)
  case list([String])

  typealias RowID = HomeSidebarOutline.RowID

  static func resolve(moving source: Int, to destination: Int, in outline: HomeSidebarOutline) -> Self? {
    let items = outline.items
    guard items.indices.contains(source) else { return nil }

    let others = items.enumerated().filter { $0.offset != source }.map(\.element)
    let before = Array(others.prefix(destination > source ? destination - 1 : destination))
    switch items[source].row {
    case let .header(.section(section), _):
      return .section(section.id, toIndex: before.filter(\.isCustomHeader).count)
    case let .header(.group(group, _), _):
      return groupMove(group, items: items, before: before, after: others.dropFirst(before.count))
    case .header:
      return nil
    case let .bot(bot, _):
      return botRegion(items).placement(dropping: bot.id, below: before.map(\.id)).map { .bot(bot.bot, $0) }
    case let .entry(entry, area):
      guard entry.isTopLevelWorkspace, case let .workspace(workspace) = entry.row else {
        return nestedMove(source: source, destination: destination, items: items)
      }
      return workspaceMove(workspace, area: area, outline: outline, before: before)
    }
  }

  private static func groupMove(
    _ group: String, items: [HomeSidebarOutline.Item], before: [HomeSidebarOutline.Item],
    after: ArraySlice<HomeSidebarOutline.Item>
  ) -> Self? {
    let moved = before.compactMap(\.listGroup) + [group] + after.compactMap(\.listGroup)
    return moved == items.compactMap(\.listGroup) ? nil : .list(moved)
  }

  private static func workspaceMove(
    _ workspace: HomeSidebarWorkspace, area: HomeSidebarOutline.Area, outline: HomeSidebarOutline,
    before: [HomeSidebarOutline.Item]
  ) -> Self? {
    let region = workspaceRegion(outline, dragging: workspace, from: area)
    return region.drop(workspace.id, below: before.map(\.id)).map {
      .workspace(workspace.id, $0, movesSections: region.movesSections)
    }
  }

  private static func nestedMove(source: Int, destination: Int, items: [HomeSidebarOutline.Item]) -> Self? {
    let entries = items.enumerated().compactMap { offset, item in item.entry.map { (offset, $0) } }
    guard let index = entries.firstIndex(where: { $0.0 == source }) else { return nil }

    let target = entries.filter { $0.0 < destination }.count
    return HomeSidebarListEntry.move(index, to: target, in: entries.map(\.1)).map(Self.nested)
  }

  private static func botRegion(_ items: [HomeSidebarOutline.Item]) -> SidebarDropRegion<RowID> {
    SidebarDropRegion(slots: items.compactMap(\.botSlot), movesSections: true)
  }

  private static func workspaceRegion(
    _ outline: HomeSidebarOutline, dragging workspace: HomeSidebarWorkspace, from area: HomeSidebarOutline.Area
  ) -> SidebarDropRegion<RowID> {
    let arrangesList = SidebarWorkspaceDrops.arrangesList(
      hasNoProject: workspace.hasNoProject, grouping: outline.grouping)
    let slots = outline.items.compactMap { item in
      item.workspaceSlot(draggingFrom: area) ?? (arrangesList ? item.arrangedSlot(in: outline.items) : nil)
    }
    return SidebarWorkspaceDrops.topLevelRegion(slots: slots, canPin: workspace.canPin, arrangesList: arrangesList)
  }
}

extension HomeSidebarOutline.Item {
  fileprivate var isCustomHeader: Bool {
    guard case .header(.section, _) = row else { return false }
    return true
  }

  fileprivate var entry: HomeSidebarListEntry? {
    guard case let .entry(entry, _) = row else { return nil }
    return entry
  }

  fileprivate var listGroup: String? {
    switch row {
    case let .header(.group(group, _), _): group
    case let .entry(entry, .noProject(group)) where entry.isTopLevelWorkspace: group
    default: nil
    }
  }

  fileprivate var botSlot: SidebarDropSlot<HomeSidebarOutline.RowID>? {
    switch row {
    case let .bot(bot, section): .item(bot.id, row: id, destination: .section(section))
    case let .header(.section(section), _): .header(id, destination: .section(section.id))
    default: nil
    }
  }

  fileprivate func workspaceSlot(
    draggingFrom source: HomeSidebarOutline.Area
  ) -> SidebarDropSlot<HomeSidebarOutline.RowID>? {
    switch row {
    case .header(.pinned, _): return .header(id, destination: .pinned)
    case let .header(.section(section), _): return .header(id, destination: .section(section.id))
    case .header(.list, _): return .header(id, destination: .section(nil))
    case let .entry(entry, area) where entry.isTopLevelWorkspace:
      return destination(of: area, draggingFrom: source).map { .item(entry.id, row: id, destination: $0) }
    default: return nil
    }
  }

  fileprivate func arrangedSlot(in items: [Self]) -> SidebarDropSlot<HomeSidebarOutline.RowID>? {
    switch row {
    case let .header(.group(group, _), _):
      .group(group, row: id, rows: items.filter { $0.block == block }.map(\.id))
    case let .entry(entry, .noProject) where entry.isTopLevelWorkspace:
      .item(entry.id, row: id, destination: .section(nil))
    default: nil
    }
  }

  private func destination(
    of area: HomeSidebarOutline.Area, draggingFrom source: HomeSidebarOutline.Area
  ) -> SidebarPlacement.Destination? {
    switch area {
    case .pinned: .pinned
    case let .section(id): .section(id)
    case let .list(group) where group == SidebarWorkspaceGroup.flatID || area == source: .section(nil)
    case .list, .noProject: nil
    }
  }
}
