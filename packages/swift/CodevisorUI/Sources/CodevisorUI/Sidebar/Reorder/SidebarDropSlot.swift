import CodevisorCore
import Foundation

public struct SidebarDropSlot<RowID: Hashable>: Equatable {
  public let row: RowID
  public let itemID: UUID?
  public let destination: SidebarPlacement.Destination
  public let rows: [RowID]

  public static func header(_ row: RowID, destination: SidebarPlacement.Destination) -> Self {
    Self(row: row, itemID: nil, destination: destination, rows: [row])
  }

  public static func item(
    _ id: UUID, row: RowID, destination: SidebarPlacement.Destination, rows: [RowID]? = nil
  ) -> Self {
    Self(row: row, itemID: id, destination: destination, rows: rows ?? [row])
  }

  public var isHeader: Bool { itemID == nil }
}
