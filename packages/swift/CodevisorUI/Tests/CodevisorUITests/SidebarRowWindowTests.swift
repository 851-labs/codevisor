import CoreGraphics
import Testing
@testable import CodevisorUI

struct SidebarRowWindowTests {
  private let rowHeight: CGFloat = 40
  private let spacing: CGFloat = 1

  private func window(
    _ ids: [String], shown band: ClosedRange<CGFloat>, keeping kept: Set<String> = [],
    visibility: (String) -> SidebarRowVisibility = { _ in .shown }
  ) -> [String] {
    let rows = ids.map { SidebarRowFold.Placement($0, visibility($0)) }
    let heights = Array(repeating: rowHeight, count: rows.count)
    let window = SidebarRowWindow(rows, heights: heights, spacing: spacing, shown: band, keeping: kept)
    return window.entries.map { entry in
      switch entry {
      case let .row(_, id): id
      case let .gap(gap): "gap(\(gap.firstID) \(Int(gap.height)))"
      }
    }
  }

  @Test("Only rows that reach the shown band are built; the rest collapse into spacers of the same height")
  func offscreenRowsBecomeSpacers() {
    #expect(window(["a", "b", "c", "d", "e", "f"], shown: 82...120) == ["gap(a 81)", "c", "gap(d 122)"])
  }

  @Test("A kept row is built even far outside the band, so it can be scrolled to")
  func keptRowsStayBuilt() {
    #expect(window(["a", "b", "c", "d", "e"], shown: 0...10, keeping: ["d"]) == ["a", "gap(b 81)", "d", "gap(e 40)"])
  }

  @Test("Off-screen rows folding differently get their own spacers, so each fold keeps its own block")
  func foldingRunsStaySeparate() {
    let leaving = SidebarRowVisibility.shown.retargeted(to: 0, by: 0)
    let ids = ["a", "b", "c", "d"]
    #expect(
      window(ids, shown: 0...10) { $0 == "c" || $0 == "d" ? leaving : .shown } == ["a", "gap(b 40)", "gap(c 81)"])
  }

  @Test("Rows folding out take no room when deciding what is on screen")
  func leavingRowsTakeNoRoom() {
    let leaving = SidebarRowVisibility.shown.retargeted(to: 0, by: 0)
    #expect(
      window(["a", "b", "c"], shown: 70...80) { $0 == "a" ? leaving : .shown } == ["gap(a 40)", "gap(b 40)", "c"])
  }
}
