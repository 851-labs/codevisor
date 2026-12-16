import CodevisorCore
import Foundation

public enum SidebarWorkspaceDrops {
  public static func region(dragging id: UUID, in rows: [SidebarRow]) -> SidebarDropRegion<SidebarRowID>? {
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

    return topLevelRegion(slots: sectioned(rows, dragging: placement), canPin: SidebarPins.canPin(item))
  }

  public static func topLevelRegion<RowID>(
    slots: [SidebarDropSlot<RowID>], canPin: Bool
  ) -> SidebarDropRegion<RowID> {
    let allowed = canPin ? slots : slots.filter { $0.destination != .pinned }
    return SidebarDropRegion(slots: allowed, movesSections: true, firstInsertion: 1)
  }

  public static func blocks(dragging header: SidebarRowID, in rows: [SidebarRow]) -> SidebarDropBlocks<SidebarRowID>? {
    switch header {
    case .section(.custom): SidebarDropBlocks(rows.compactMap { customBlock($0, in: rows) })
    case .group: SidebarDropBlocks(rows.compactMap { groupBlock($0, in: rows) })
    default: nil
    }
  }

  private static func sectioned(
    _ rows: [SidebarRow], dragging placement: SidebarRow.Placement
  ) -> [SidebarDropSlot<SidebarRowID>] {
    let headed = Set(rows.compactMap(\.groupID))
    return rows.compactMap { row in
      guard row.parentID == nil else { return nil }
      return switch row.kind {
      case .section(.pinned, _): .header(row.id, destination: .pinned)
      case let .section(.custom(id), _): .header(row.id, destination: .section(id))
      case .section(.list, _): .header(row.id, destination: .section(nil))
      case let .workspace(item, .pinned): slot(for: item.id, destination: .pinned, in: rows)
      case let .workspace(item, .custom(id)): slot(for: item.id, destination: .section(id), in: rows)
      case let .workspace(item, .group(group))
      where !headed.contains(group) || placement == .group(group):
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

  private static func groupBlock(_ row: SidebarRow, in rows: [SidebarRow]) -> SidebarDropBlock<SidebarRowID>? {
    guard let group = row.groupID else { return nil }
    return SidebarDropBlock(header: row.id, rows: members(placed: .group(group), in: rows))
  }

  private static func members(placed placement: SidebarRow.Placement, in rows: [SidebarRow]) -> [SidebarRowID] {
    rows.filter { $0.placement == placement }.map(\.id)
  }
}
