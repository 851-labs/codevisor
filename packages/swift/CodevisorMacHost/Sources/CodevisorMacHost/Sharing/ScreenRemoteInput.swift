import AppKit
import ScreenSharing
import ScreenSharingV2

@MainActor
final class ScreenRemoteInput {
  private let control: ScreenSharingHostControl
  private let clipboard: ScreenSharingHostClipboard
  private var monitor: Task<Void, Never>?

  init(ticket: UInt64, display: ScreenSharingSharedDisplay, peer: ScreenSharingV2HostLink) {
    let channels = peer.linkChannels
    let injector = ScreenSharingInputInjector(displayBounds: { display.bounds })
    let control = ScreenSharingHostControl(
      looksEvery: 0.25,
      availability: { [metrics = peer.metrics] in
        guard metrics.counter(ScreenSharingV2Host.sentFramesMetric) > 0 else { return "Wait for live video." }
        guard injector.isAvailable, AXIsProcessTrusted() else {
          return "Allow Codevisor in Privacy & Security → Accessibility on the host Mac."
        }
        return nil
      },
      inject: { injector.post($0) },
      send: { [weak channels] in channels?.control.send($0) ?? false })
    self.control = control
    control.onChanged = { active in
      ScreenEvents.send(.init(ticket: ticket, kind: active ? "controlling" : "released"))
    }
    channels.control.onMessage = { [weak control] message in
      if case .request(let id) = message {
        ScreenEvents.send(.init(ticket: ticket, kind: "control", token: id.uuidString))
      } else {
        control?.receive(message)
      }
    }
    channels.control.onAvailabilityChanged = { [weak control] available in
      if !available { control?.revoke("Control channel closed.") }
    }
    let clipboard = ScreenSharingHostClipboard(
      channel: channels.clipboard, canReceiveUnsolicited: { [weak control] in control?.lease != nil })
    self.clipboard = clipboard
    channels.clipboardSharing.onMessage = { [weak clipboard, weak channels] message in
      if let reply = clipboard?.receive(message) { channels?.clipboardSharing.send(reply) }
    }
    monitor = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(250))
        guard let self, !Task.isCancelled else { return }
        self.control.checkDeadline()
        self.clipboard.tick()
        if self.control.lease != nil { self.clipboard.poll() }
      }
    }
  }

  func request(_ data: Data) {
    guard monitor != nil, let id = UUID(uuidString: String(decoding: data, as: UTF8.self)) else { return }
    control.receive(.request(id: id))
  }

  func release() {
    control.revoke("Screen sharing control ended.")
    clipboard.cancel(reason: "Screen sharing control ended.")
  }

  func stop() {
    monitor?.cancel()
    monitor = nil
    release()
  }
}
