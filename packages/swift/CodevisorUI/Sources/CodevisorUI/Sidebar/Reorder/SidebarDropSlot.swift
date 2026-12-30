import CodevisorCore
import Foundation

public struct SidebarDropSlot<RowID: Hashable>: Equatable {
  public enum Content: Equatable {
    case header
    case item(UUID)
    case group(String)
  }

  public let row: RowID
  public let content: Content
  public let destination: SidebarPlacement.Destination
  public let rows: [RowID]

  public static func header(_ row: RowID, destination: SidebarPlacement.Destination) -> Self {
    Self(row: row, content: .header, destination: destination, rows: [row])
  }

  public static func item(
    _ id: UUID, row: RowID, destination: SidebarPlacement.Destination, rows: [RowID]? = nil
  ) -> Self {
    Self(row: row, content: .item(id), destination: destination, rows: rows ?? [row])
  }

  public static func group(_ id: String, row: RowID, rows: [RowID]) -> Self {
    Self(row: row, content: .group(id), destination: .section(nil), rows: rows)
  }

  public var itemID: UUID? {
    guard case let .item(id) = content else { return nil }
    return id
  }

  public var isHeader: Bool { content == .header }

  var listGroupID: String? {
    guard destination == .section(nil) else { return nil }

    return switch content {
    case .header: nil
    case let .item(id): SidebarWorkspaceGroup.noProjectID(id)
    case let .group(id): id
    }
  }

  func isAbove(in rowsAbove: Set<RowID>) -> Bool {
    guard case .group = content else { return rowsAbove.contains(row) }
    return rows.count(where: rowsAbove.contains) * 2 > rows.count
  }
}
