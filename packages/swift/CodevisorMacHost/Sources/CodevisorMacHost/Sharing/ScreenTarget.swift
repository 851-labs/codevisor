import AppKit
import CodevisorClient
import ScreenSharing
import ScreenSharingV2

@MainActor
final class ScreenTarget {
  private let ticket: UInt64
  private let display: ScreenSharingSharedDisplay
  private let capture: ScreenSharingCapture
  private let peer: ScreenSharingV2HostLink
  private var physical: ServerScreenSharingDisplay
  private var temporary: ScreenSharingHostVirtualDisplay?
  private var transition: Task<Void, Never>?
  private var resize: Task<Void, Never>?
  private var refresh: Task<Void, Never>?
  private var observer: NSObjectProtocol?
  private let release: () -> Void
  private let failed: () -> Void

  init(
    ticket: UInt64, display: ScreenSharingSharedDisplay, physical: ServerScreenSharingDisplay,
    capture: ScreenSharingCapture, peer: ScreenSharingV2HostLink, release: @escaping () -> Void,
    failed: @escaping () -> Void
  ) {
    self.ticket = ticket
    self.display = display
    self.physical = physical
    self.capture = capture
    self.peer = peer
    self.release = release
    self.failed = failed
    capture.onStopped = { [weak self] _ in self?.refreshScreens(restart: true) }
    observer = NotificationCenter.default.addObserver(
      forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.refreshScreens() }
    }
    let channel = peer.linkChannels.display
    channel.onAvailabilityChanged = { [weak channel] available in
      if available { channel?.send(.ready) }
    }
    channel.onMessage = { [weak self] message in
      switch message {
      case .resize(let width, let height): self?.schedule((width, height))
      case .restore: self?.schedule(nil)
      default: break
      }
    }
  }

  private func refreshScreens(restart: Bool = false) {
    if !restart, transition != nil || temporary != nil { return }
    refresh?.cancel()
    refresh = Task {
      do {
        try await Task.sleep(for: .milliseconds(300))
        let screens = try await ScreenDevices.displays()
        try Task.checkCancellation()
        ScreenEvents.send(.init(ticket: ticket, kind: "displays", displays: screens))
        if restart, screens.contains(where: { $0.id == physical.id }) {
          release()
          try await restartStream()
        }
      } catch is CancellationError {} catch { failed() }
    }
  }

  private func schedule(_ size: (Int, Int)?) {
    resize?.cancel()
    resize = Task {
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled else { return }
      move(to: nil, size: size)
    }
  }

  func change(_ next: ServerScreenSharingDisplay) {
    resize?.cancel()
    refresh?.cancel()
    move(to: next, size: nil)
  }

  private func move(to next: ServerScreenSharingDisplay?, size: (Int, Int)?) {
    let previous = transition
    transition = Task {
      await previous?.value
      guard observer != nil, !Task.isCancelled else { return }
      release()
      do {
        try await stopStream()
        if let next {
          guard let uuid = CFUUIDCreateFromString(nil, next.id as CFString) else { throw CancellationError() }
          let id = CGDisplayGetDisplayIDFromUUID(uuid)
          guard id != 0, CGDisplayIsOnline(id) != 0 else { throw ScreenSharingError.unavailable("Display removed.") }
          removeTemporary()
          display.displayID = id
          physical = next
        }
        do { try await apply(size) } catch {
          removeTemporary()
          peer.linkChannels.display.send(.unavailable("The Mac couldn't change the display size."))
        }
        try Task.checkCancellation()
        try await startStream()
        if next != nil { ScreenEvents.send(.init(ticket: ticket, kind: "switched")) }
        transition = nil
      } catch { failed() }
    }
  }

  private func apply(_ requested: (Int, Int)?) async throws {
    let mode = ScreenSharingHostRetina.SharedDisplay(display: display.displayID)
    let size = ScreenSharingHostRetina.virtualDisplaySize(
      dynamic: requested, shared: mode, virtualDisplaysAvailable: ScreenSharingHostVirtualDisplay.isAvailable)
    if let size {
      if let temporary {
        try await temporary.resize(width: size.width, height: size.height)
      } else {
        let created = try ScreenSharingHostVirtualDisplay(
          width: size.width, height: size.height, standingInFor: display.displayID, mirrors: !mode.isHeadless)
        temporary = created
        try await created.show()
        try Task.checkCancellation()
        display.virtualDisplayID = created.displayID
      }
    } else {
      removeTemporary()
    }
    peer.linkChannels.display.send(.resized(width: size?.width ?? 0, height: size?.height ?? 0))
  }

  func begin() async throws {
    if ScreenSharingHostRetina.SharedDisplay(display: display.displayID).isHeadless {
      do { try await apply(nil) } catch { removeTemporary() }
    }
    try Task.checkCancellation()
    try await startStream()
  }

  private func startStream() async throws {
    let metrics = peer.metrics
    let config = try ScreenSharingV2Profile.captureConfiguration(
      width: temporary.map { $0.size.width * 2 } ?? physical.width,
      height: temporary.map { $0.size.height * 2 } ?? physical.height)
    try await peer.prepareVideoConfiguration(config)
    let activity = { ScreenSharingCaptureStallRecovery.activity(metrics.counters()) }
    let baseline = activity()
    let recovery = ScreenSharingCaptureStallRecovery(
      callbacks: activity,
      restartCapture: { [self] in
        try await stopStream()
        try await start(config)
      }, restartDaemon: { false }, lastDaemonRestart: { nil },
      now: { ProcessInfo.processInfo.systemUptime }, sleep: { try await Task.sleep(for: $0) },
      onStalled: release)
    try await recovery.start { [self] _ in try await start(config) }
    guard try await recovery.run(baseline: baseline) != .failed else { throw ScreenSharingCaptureStallRecovery.stuck }
  }

  private func start(_ config: ScreenSharingVideoConfiguration) async throws {
    try Task.checkCancellation()
    guard observer != nil else { throw CancellationError() }
    try await capture.start(
      displayID: temporary?.displayID ?? display.displayID, configuration: config,
      sink: peer.frameRouter, metrics: peer.metrics)
  }

  private func stopStream() async throws {
    guard await ScreenSharingCaptureStallRecovery.stop({ [capture] in try await capture.stop() }) else {
      throw ScreenSharingCaptureStallRecovery.stuck
    }
    try Task.checkCancellation()
  }

  private func restartStream() async throws {
    try await stopStream()
    try await startStream()
  }

  private func removeTemporary() {
    temporary?.release()
    temporary = nil
    display.virtualDisplayID = nil
  }

  func stop() {
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    capture.onStopped = nil
    transition?.cancel()
    resize?.cancel()
    refresh?.cancel()
    removeTemporary()
  }
}
