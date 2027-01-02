import CoreVideo
import Foundation
import ScreenSharing

enum SimulatorCall: UInt64 {
  case open = 230
  case close, wait, picture, state, end, send

  private static let longestWait = 1000

  func answer(_ number: UInt64, _ input: Data, _ output: UnsafeMutableRawBufferPointer) -> UInt64 {
    let panes = SimulatorOwnPanes.shared
    if self == .open {
      guard let udid = String(data: input, encoding: .utf8).flatMap(UUID.init(uuidString:)) else { return 0 }
      panes.open(number, udid: udid.uuidString)
      return 1
    }
    guard let pane = panes.pane(number) else { return self == .wait ? SimulatorOwnPane.Turn.closed.rawValue : 0 }
    let size = output.isEmpty ? nil : output.count
    switch self {
    case .open: return 0
    case .close:
      panes.close(number)
      return 1
    case .wait: return pane.wait(milliseconds: Self.longestWait).rawValue
    case .picture:
      return pane.takePicture().map { UInt64(UInt(bitPattern: Unmanaged.passRetained($0).toOpaque())) } ?? 0
    case .state: return Self.hand(pane.takeState(ofSize: size), to: output)
    case .end: return Self.hand(pane.takeEnd(ofSize: size), to: output)
    case .send:
      guard let message = try? ScreenSharingSimulatorMessage.decode(input) else { return 0 }
      panes.send(number, message)
      return 1
    }
  }

  private static func hand(_ data: Data, to output: UnsafeMutableRawBufferPointer) -> UInt64 {
    if output.count == data.count { data.copyBytes(to: output) }
    return UInt64(data.count)
  }
}
