import CoreGraphics
import Testing
@testable import ComputerUse

@Suite("Computer Use window visibility")
struct ComputerUseWindowVisibilityTests {
  @Test(
    "Names why a window is out of sight, preferring what the human did to the app",
    arguments: [
      (WindowFacts(isOnScreen: nil), ComputerUseWindowVisibility.closed),
      (WindowFacts(isOnScreen: true, minimized: true), .visible),
      (WindowFacts(appHidden: true, minimized: true, onSpace: true), .appHidden),
      (WindowFacts(minimized: true, onSpace: true), .minimized),
      (WindowFacts(onSpace: true), .otherSpace),
      (WindowFacts(), .closed),
    ])
  func classify(facts: WindowFacts, expected: ComputerUseWindowVisibility) {
    let visibility = ComputerUseWindowVisibility.classify(
      isOnScreen: facts.isOnScreen,
      appIsHidden: { facts.appHidden },
      isMinimized: { facts.minimized },
      isOnAnySpace: { facts.onSpace })
    #expect(visibility == expected)
  }

  @Test(
    "Says why a window can't be recorded, and what helps",
    arguments: [
      (ComputerUseWindowVisibility.minimized, "Restore it with windowAction"),
      (.appHidden, "Calculator is hidden"),
      (.closed, "Call list_recording_targets again"),
      (.visible, "Raise it with windowAction"),
      (.otherSpace, "Raise it with windowAction"),
    ])
  func unrecordable(visibility: ComputerUseWindowVisibility, expected: String) {
    #expect(computerUseUnrecordableReason(visibility, appName: "Calculator").contains(expected))
  }

  @Test("Asks the window server with raw window IDs, the only form its description call reads")
  func windowIDList() {
    let list = computerUseWindowIDList([7, 4_000_000_000])

    #expect(CFArrayGetCount(list) == 2)
    #expect(UInt(bitPattern: CFArrayGetValueAtIndex(list, 0)) == 7)
    #expect(UInt(bitPattern: CFArrayGetValueAtIndex(list, 1)) == 4_000_000_000)
  }

  @Test("Notices when a click lifted the app over the window that the person works in")
  func coveredWindow() {
    #expect(computerUseIsCovered(7, by: 8, frontToBack: [1, 8, 7]))
    #expect(!computerUseIsCovered(7, by: 8, frontToBack: [7, 1, 8]))
    #expect(!computerUseIsCovered(7, by: 9, frontToBack: [1, 8, 7]))
    #expect(!computerUseIsCovered(9, by: 8, frontToBack: [1, 8, 7]))
  }

  @Test("Finds a window among those of the Space that shows")
  func visibleSpace() {
    let windows = [[kCGWindowNumber as String: 7]]

    #expect(computerUseWindowIsOnVisibleSpace(7, windowInfo: windows))
    #expect(!computerUseWindowIsOnVisibleSpace(8, windowInfo: windows))
  }
}

struct WindowFacts: Sendable, CustomTestStringConvertible {
  var isOnScreen: Bool? = false
  var appHidden = false
  var minimized = false
  var onSpace = false

  var testDescription: String {
    "onScreen=\(isOnScreen.map(String.init) ?? "unlisted") hidden=\(appHidden) minimized=\(minimized) onSpace=\(onSpace)"
  }
}
