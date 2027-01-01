import AppKit
import Testing

@testable import CodevisorMacHost

struct ControlCursorTests {
  @Test func aMissingCursorHidesWithoutChangingTheImageBuffer() {
    var bytes = [UInt8](repeating: 3, count: 64 * 64 * 4)
    let status = bytes.withUnsafeMutableBufferPointer { out in
      ControlCursor.sample(Data("absent".utf8), out.baseAddress, UInt64(out.count))
    }
    #expect(status == 1)
    #expect(bytes.allSatisfy { $0 == 3 })
  }

  @Test func panelOriginKeepsThePointerTipStationary() {
    let point = CGPoint(x: -72, y: 120)
    let origin = computerUseCursorPanelOrigin(for: point)
    let anchor = ComputerUseCursorMetrics.tipAnchor
    #expect(abs(origin.x + anchor.x - point.x) < 0.001)
    #expect(abs(origin.y + anchor.y - point.y) < 0.001)
  }
}
