import Foundation
import ScreenSharing
import Synchronization

final class SimulatorOwnPanes: Sendable {
  static let shared = SimulatorOwnPanes()
  private let open = Mutex<[UInt64: SimulatorOwnPane]>([:])

  func pane(_ number: UInt64) -> SimulatorOwnPane? { open.withLock { $0[number] } }

  func open(_ number: UInt64, udid: String) {
    let pane = SimulatorOwnPane(udid: udid)
    open.withLock { $0[number] = pane }
    onMain { screens in Task { await screens.show(pane) } }
  }

  func close(_ number: UInt64) {
    guard let pane = open.withLock({ $0.removeValue(forKey: number) }) else { return }
    pane.close()
    onMain { $0.hide(pane) }
  }

  func send(_ number: UInt64, _ message: ScreenSharingSimulatorMessage) {
    guard let pane = pane(number) else { return }
    onMain { $0.send(message, from: pane) }
  }

  private func onMain(_ work: @escaping @MainActor @Sendable (SimulatorOwnScreens) -> Void) {
    DispatchQueue.main.async { work(StreamRequests.shared.ownScreens) }
  }
}
