import CodevisorCore
import Foundation

public enum SidebarWorkspaceDrops {
  public static func region(
    dragging id: UUID, in rows: [SidebarRow], grouping: SidebarGrouping
  ) -> SidebarDropRegion<SidebarRowID>? {
    guard let row = rows.first(where: { $0.id == .workspace(id) }),
      case let .workspace(item, placement) = row.kind, placement != .archived
    else { return nil }

    if let parent = row.parentID {
      let siblings = rows.compactMap { row -> SidebarDropSlot<SidebarRowID>? in
        guard row.parentID == parent, case let .workspace(sibling, _) = row.kind else { return nil }
        return slot(for: sibling.id, destination: .section(nil), in: rows)
      }
      return SidebarDropRegion(slots: siblings, movesSections: false)
    }

    let arrangesList = arrangesList(hasNoProject: item.hasNoProject, grouping: grouping)
    return topLevelRegion(
      slots: sectioned(rows, dragging: placement, arrangesList: arrangesList), canPin: SidebarPins.canPin(item),
      arrangesList: arrangesList)
  }

  public static func arrangesList(hasNoProject: Bool, grouping: SidebarGrouping) -> Bool {
    hasNoProject && grouping == .project
  }

  public static func topLevelRegion<RowID>(
    slots: [SidebarDropSlot<RowID>], canPin: Bool, arrangesList: Bool
  ) -> SidebarDropRegion<RowID> {
    let allowed = canPin ? slots : slots.filter { $0.destination != .pinned }
    return SidebarDropRegion(slots: allowed, movesSections: true, firstInsertion: 1, arrangesList: arrangesList)
  }

  public static func blocks(dragging header: SidebarRowID, in rows: [SidebarRow]) -> SidebarDropBlocks<SidebarRowID>? {
    switch header {
    case .section(.custom): SidebarDropBlocks(rows.compactMap { customBlock($0, in: rows) })
    case .group: SidebarDropBlocks(rows.compactMap { listBlock($0, in: rows) })
    default: nil
    }
  }

  public static func arrangement(
    moving header: SidebarRowID, to index: Int, in blocks: SidebarDropBlocks<SidebarRowID>
  ) -> [String] {
    ListReorder.moving(header, to: index, in: blocks.headers).compactMap { row in
      switch row {
      case let .group(id): id
      case let .workspace(id): SidebarWorkspaceGroup.noProjectID(id)
      default: nil
      }
    }
  }

  private static func sectioned(
    _ rows: [SidebarRow], dragging placement: SidebarRow.Placement, arrangesList: Bool
  ) -> [SidebarDropSlot<SidebarRowID>] {
    rows.compactMap { row in
      guard row.parentID == nil else { return nil }
      return switch row.kind {
      case .section(.pinned, _): .header(row.id, destination: .pinned)
      case let .section(.custom(id), _): .header(row.id, destination: .section(id))
      case .section(.list, _): .header(row.id, destination: .section(nil))
      case let .workspace(item, .pinned): slot(for: item.id, destination: .pinned, in: rows)
      case let .workspace(item, .custom(id)): slot(for: item.id, destination: .section(id), in: rows)
      case let .workspace(item, .noProject) where arrangesList:
        slot(for: item.id, destination: .section(nil), in: rows)
      case let .group(id, _, _) where arrangesList:
        .group(id, row: row.id, rows: [row.id] + members(placed: .group(id), in: rows))
      case let .workspace(item, .group(group))
      where group == SidebarWorkspaceGroup.flatID || placement == .group(group):
        slot(for: item.id, destination: .section(nil), in: rows)
      default: nil
      }
    }
  }

  private static func slot(
    for id: UUID, destination: SidebarPlacement.Destination, in rows: [SidebarRow]
  ) -> SidebarDropSlot<SidebarRowID> {
    let members = SidebarRows.subtree(of: id, in: rows)
    let tabs = members.flatMap { SidebarRows.tabs(of: $0, in: rows) }.map(SidebarRowID.tab)
    return .item(id, row: .workspace(id), destination: destination, rows: members.map(SidebarRowID.workspace) + tabs)
  }

  private static func customBlock(_ row: SidebarRow, in rows: [SidebarRow]) -> SidebarDropBlock<SidebarRowID>? {
    guard case let .section(.custom(id), _) = row.kind else { return nil }
    return SidebarDropBlock(header: row.id, rows: members(placed: .custom(id), in: rows))
  }

  private static func listBlock(_ row: SidebarRow, in rows: [SidebarRow]) -> SidebarDropBlock<SidebarRowID>? {
    if case let .workspace(item, .noProject) = row.kind, row.parentID == nil {
      return SidebarDropBlock(header: row.id, rows: slot(for: item.id, destination: .section(nil), in: rows).rows)
    }
    guard let group = row.groupID else { return nil }
    return SidebarDropBlock(header: row.id, rows: members(placed: .group(group), in: rows))
  }

  private static func members(placed placement: SidebarRow.Placement, in rows: [SidebarRow]) -> [SidebarRowID] {
    rows.filter { $0.placement == placement }.map(\.id)
  }
}
