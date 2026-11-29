import CoreGraphics

public struct SidebarRowWindow<ID: Hashable> {
  public enum EntryID: Hashable {
    case row(ID)
    case gap(ID)
  }

  public enum Entry: Equatable, Identifiable {
    case row(index: Int, id: ID)
    case gap(SidebarRowGap<ID>)

    public var id: EntryID {
      switch self {
      case let .row(_, id): .row(id)
      case let .gap(gap): .gap(gap.firstID)
      }
    }
  }

  public struct Slot: Equatable {
    public let id: ID
    public let top: CGFloat
    public let height: CGFloat
    public let isBuilt: Bool
  }

  public let entries: [Entry]
  public let slots: [Slot]

  public init(
    _ rows: [SidebarRowFold.Placement<ID>], heights: [CGFloat], spacing: CGFloat,
    shown band: ClosedRange<CGFloat>, keeping kept: Set<ID>
  ) {
    slots = Self.slots(of: rows, heights: heights, spacing: spacing, band: band, kept: kept)
    entries = Self.entries(rows, slots: slots, heights: heights, spacing: spacing)
  }

  private static func slots(
    of rows: [SidebarRowFold.Placement<ID>], heights: [CGFloat], spacing: CGFloat, band: ClosedRange<CGFloat>,
    kept: Set<ID>
  ) -> [Slot] {
    var top: CGFloat = 0
    return zip(rows, heights).map { row, height in
      let shownHeight = height * row.visibility.target
      let reachesBand = top <= band.upperBound && top + shownHeight >= band.lowerBound
      defer { if shownHeight > 0 { top += shownHeight + spacing } }
      return Slot(id: row.id, top: top, height: shownHeight, isBuilt: reachesBand || kept.contains(row.id))
    }
  }

  private static func entries(
    _ rows: [SidebarRowFold.Placement<ID>], slots: [Slot], heights: [CGFloat], spacing: CGFloat
  ) -> [Entry] {
    var entries: [Entry] = []
    var gap: SidebarRowGap<ID>?
    func closeGap() {
      if let gap { entries.append(.gap(gap)) }
      gap = nil
    }
    for (index, row) in rows.enumerated() {
      if slots[index].isBuilt {
        closeGap()
        entries.append(.row(index: index, id: row.id))
      } else if let open = gap, open.visibility == row.visibility {
        gap = open.extended(by: heights[index], spacing: spacing)
      } else {
        closeGap()
        gap = SidebarRowGap(firstID: row.id, height: heights[index], visibility: row.visibility)
      }
    }
    closeGap()
    return entries
  }
}

public struct SidebarRowGap<ID: Hashable>: Equatable {
  public let firstID: ID
  public let height: CGFloat
  public let visibility: SidebarRowVisibility

  func extended(by rowHeight: CGFloat, spacing: CGFloat) -> Self {
    Self(firstID: firstID, height: height + spacing + rowHeight, visibility: visibility)
  }
}
