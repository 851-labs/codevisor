import CoreGraphics
import Testing
import ComputerUse
@testable import CodevisorCoreMac

@MainActor
@Suite("Computer Use window visibility")
struct ComputerUseWindowVisibilityMonitorTests {
  @Test("Reads accessibility only when the window's on-screen state changes, and reports its return")
  func monitor() {
    let fake = FakeWindowServer()
    let monitor = ComputerUseWindowVisibilityMonitor(dependencies: fake.dependencies)
    let target = ComputerUseWindowVisibilityMonitor.Target(pid: 42, windowID: 7)

    #expect(monitor.read(["s": target])["s"] == .init(visibility: .visible, becameVisible: false))
    fake.isOnScreen = false
    fake.minimized = true
    #expect(monitor.read(["s": target])["s"] == .init(visibility: .minimized, becameVisible: false))
    #expect(monitor.read(["s": target])["s"] == .init(visibility: .minimized, becameVisible: false))
    #expect(fake.minimizedReads == 1)

    fake.isOnScreen = true
    #expect(monitor.read(["s": target])["s"] == .init(visibility: .visible, becameVisible: true))
    #expect(monitor.read(["s": target])["s"] == .init(visibility: .visible, becameVisible: false))
    #expect(fake.minimizedReads == 1)
  }
}

@MainActor
private final class FakeWindowServer {
  var isOnScreen = true
  var minimized = false
  var minimizedReads = 0

  var dependencies: ComputerUseWindowVisibilityMonitor.Dependencies {
    .init(
      isOnScreen: { [unowned self] _ in isOnScreen },
      appIsHidden: { _ in false },
      isMinimized: { [unowned self] _ in
        minimizedReads += 1
        return minimized
      },
      isOnAnySpace: { _ in true })
  }
}
