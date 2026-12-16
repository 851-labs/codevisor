import CodevisorCore

public enum SidebarItemDropTarget: Equatable, Sendable {
  case header(SidebarPlacement.Destination)
  case insertion(Int)
}
