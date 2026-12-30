import CodevisorCore
import CodevisorUI
import SwiftUI

extension SidebarView {
  var reordersGroups: Bool { grouping != .flat }

  var listOrder: SidebarListOrder {
    SidebarListOrder(
      environment: environment, grouping: grouping, orderKeys: SidebarWorkspaceGroup.orderKeys(workspaceGroups))
  }

  func headerReorder(_ header: SidebarRowID, isEnabled: Bool = true) -> SidebarReorderable<SidebarRowID> {
    SidebarReorderable(
      reorder: reorder, row: header, isEnabled: isEnabled,
      lift: {
        guard let blocks = SidebarWorkspaceDrops.blocks(dragging: header, in: sidebarRows) else { return }
        frameUnbuiltRows()
        reorder.liftBlock(header, in: blocks)
      },
      commit: commitHeaderDrop)
  }

  private func commitHeaderDrop(_ drop: SidebarReorder<SidebarRowID>.Drop) {
    guard case let .block(blocks) = drop.lifted.lift, case let .block(index) = drop.target else { return }

    switch drop.lifted.row {
    case let .section(.custom(id)):
      environment.workspaceSections.moveSection(id, toIndex: index)
    case .group:
      listOrder.arrange(SidebarWorkspaceDrops.arrangement(moving: drop.lifted.row, to: index, in: blocks))
    default:
      break
    }
  }
}
