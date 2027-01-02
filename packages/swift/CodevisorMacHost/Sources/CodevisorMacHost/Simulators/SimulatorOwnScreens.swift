import Foundation
import ScreenSharing

@MainActor
final class SimulatorOwnScreens {
  static let watch = Duration.seconds(1)

  private let host: SimulatorStreamHost
  private var shown: [SimulatorOwnPane] = []
  private var watching: Task<Void, Never>?

  init(host: SimulatorStreamHost) {
    self.host = host
    host.onStateChange = { [weak self] udid, state in
      self?.shown.filter { $0.udid == udid }.forEach { $0.show(state) }
    }
  }

  func show(_ pane: SimulatorOwnPane) async {
    do {
      guard try host.isBooted(pane.udid) else { return pane.end(.nothingToView) }
      let device = try host.attach(udid: pane.udid)
      guard await host.screenSize(of: device) != nil, pane.isOpen else {
        host.release(udid: pane.udid)
        return pane.end(.nothingToView)
      }
      shown.append(pane)
      pane.show(device.state)
      device.show(to: pane)
      startWatching()
    } catch {
      pane.end(.failed(ScreenSharingHostFailure(error).sentence ?? "The simulator screen is unavailable."))
    }
  }

  func hide(_ pane: SimulatorOwnPane) {
    guard let index = shown.firstIndex(where: { $0 === pane }) else { return }
    shown.remove(at: index)
    let device = host.device(pane.udid)
    device?.hide(from: pane)
    device?.releaseTouches()
    host.release(udid: pane.udid)
    if shown.isEmpty {
      watching?.cancel()
      watching = nil
    }
  }

  func send(_ message: ScreenSharingSimulatorMessage, from pane: SimulatorOwnPane) {
    guard shown.contains(where: { $0 === pane }) else { return }
    host.device(pane.udid)?.receive(message)
  }

  func shutdown() {
    for pane in shown {
      pane.end(.failed("The Mac stopped sharing the simulator."))
      hide(pane)
    }
  }

  func endThoseShutDown() {
    for pane in shown where (try? host.isBooted(pane.udid)) != true {
      pane.end(.nothingToView)
      hide(pane)
    }
  }

  private func startWatching() {
    guard watching == nil else { return }
    watching = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: Self.watch)
        guard let self, !Task.isCancelled else { return }
        self.endThoseShutDown()
      }
    }
  }
}
