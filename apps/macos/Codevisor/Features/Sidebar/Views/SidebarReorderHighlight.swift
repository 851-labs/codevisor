import CodevisorCore
import CodevisorUI
import SwiftUI

struct SidebarReorderHighlight<RowID: Hashable>: ViewModifier {
  let reorder: SidebarReorder<RowID>
  let destination: SidebarPlacement.Destination

  func body(content: Content) -> some View {
    content.background(SidebarDropHighlight(isActive: reorder.isHeaderTarget(destination)))
  }
}
