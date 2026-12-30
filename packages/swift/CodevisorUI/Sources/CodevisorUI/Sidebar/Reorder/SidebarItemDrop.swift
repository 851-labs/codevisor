import CodevisorCore
import Foundation

public enum SidebarItemDrop: Equatable, Sendable {
  case move(SidebarPlacement.Destination)
  case place(SidebarPlacement, siblings: [UUID])
  case arrange([String])
}
