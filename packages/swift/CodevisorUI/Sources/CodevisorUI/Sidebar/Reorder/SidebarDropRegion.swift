import CodevisorCore
import CoreGraphics
import Foundation

public struct SidebarDropRegion<RowID: Hashable>: Equatable {
  public let slots: [SidebarDropSlot<RowID>]
  public let movesSections: Bool
  public let firstInsertion: Int
  public let arrangesList: Bool

  public init(
    slots: [SidebarDropSlot<RowID>], movesSections: Bool, firstInsertion: Int = 0, arrangesList: Bool = false
  ) {
    self.slots = slots
    self.movesSections = movesSections
    self.firstInsertion = firstInsertion
    self.arrangesList = arrangesList
  }

  public func slot(of id: UUID) -> SidebarDropSlot<RowID>? {
    slots.first { $0.itemID == id }
  }

  public func others(excluding id: UUID) -> [SidebarDropSlot<RowID>] {
    slots.filter { $0.itemID != id }
  }

  public func placement(insertingAt index: Int, excluding id: UUID) -> SidebarPlacement {
    let others = others(excluding: id)
    guard others.indices.contains(index - 1) else {
      return SidebarPlacement(section: nil, after: nil)
    }

    let predecessor = others[index - 1]
    return SidebarPlacement(destination: predecessor.destination, after: predecessor.itemID)
  }

  public func placement(dropping id: UUID, below rowsAbove: [RowID]) -> SidebarPlacement? {
    insertion(dropping: id, below: rowsAbove).map { placement(insertingAt: $0, excluding: id) }
  }

  public func drop(_ id: UUID, below rowsAbove: [RowID]) -> SidebarItemDrop? {
    insertion(dropping: id, below: rowsAbove).map { drop(id, insertingAt: $0) }
  }

  public func drop(_ id: UUID, insertingAt index: Int) -> SidebarItemDrop {
    let placement = placement(insertingAt: index, excluding: id)
    guard arrangesList, placement.destination == .section(nil) else {
      return .place(placement, siblings: siblings(placing: id, at: placement))
    }
    return arrangement(placing: id, insertingAt: index).map(SidebarItemDrop.arrange) ?? .move(.section(nil))
  }

  public func siblings(placing id: UUID, at placement: SidebarPlacement) -> [UUID] {
    let members = slots.filter { $0.destination == placement.destination }.compactMap(\.itemID)
    return placement.siblings(placing: id, among: members)
  }

  public func target(dragging id: UUID, ghost: CGRect, frames: [RowID: CGRect]) -> SidebarItemDropTarget? {
    guard let current = slots.firstIndex(where: { $0.itemID == id }) else { return nil }

    if let destination = header(under: CGPoint(x: ghost.midX, y: ghost.midY), frames: frames, leaving: id) {
      return .header(destination)
    }
    let index = max(firstInsertion, insertionIndex(dragging: id, midY: ghost.midY, frames: frames))
    return index == current ? nil : .insertion(index)
  }

  public func insertionLine(at index: Int, dragging id: UUID, frames: [RowID: CGRect]) -> CGRect? {
    SidebarDropLine.frame(at: index, among: others(excluding: id).compactMap { frame(of: $0, in: frames) })
  }

  public func measured(in frames: [RowID: CGRect]) -> Self {
    Self(
      slots: slots.filter { frames[$0.row] != nil }, movesSections: movesSections, firstInsertion: firstInsertion,
      arrangesList: arrangesList)
  }

  private func insertion(dropping id: UUID, below rowsAbove: [RowID]) -> Int? {
    let above = Set(rowsAbove)
    let index = max(firstInsertion, others(excluding: id).filter { $0.isAbove(in: above) }.count)
    return index == slots.firstIndex { $0.itemID == id } ? nil : index
  }

  private func arrangement(placing id: UUID, insertingAt index: Int) -> [String]? {
    let others = others(excluding: id)
    let above = others.prefix(index).compactMap(\.listGroupID)
    let below = others.dropFirst(index).compactMap(\.listGroupID)
    guard !above.isEmpty || !below.isEmpty else { return nil }
    return above + [SidebarWorkspaceGroup.noProjectID(id)] + below
  }

  private func insertionIndex(dragging id: UUID, midY: CGFloat, frames: [RowID: CGRect]) -> Int {
    others(excluding: id).filter { frame(of: $0, in: frames).map { $0.midY < midY } ?? false }.count
  }

  private func header(
    under point: CGPoint, frames: [RowID: CGRect], leaving id: UUID
  ) -> SidebarPlacement.Destination? {
    guard movesSections else { return nil }

    let current = slot(of: id)?.destination
    let hit = slots.first { $0.isHeader && $0.destination != current && frames[$0.row]?.contains(point) == true }
    return hit?.destination
  }

  private func frame(of slot: SidebarDropSlot<RowID>, in frames: [RowID: CGRect]) -> CGRect? {
    SidebarDropLine.union(of: slot.rows, in: frames)
  }
}
