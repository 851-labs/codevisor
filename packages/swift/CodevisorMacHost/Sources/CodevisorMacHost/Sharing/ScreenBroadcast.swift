import AppKit
import CodevisorClient
import ScreenSharing
import ScreenSharingV2

@MainActor
final class ScreenBroadcast {
  let ticket: UInt64
  private let start: ScreenDevices.Start
  private let display: ScreenSharingSharedDisplay
  private let activity = ScreenSharingHostActivity.shared.claim()
  private let capture = ScreenSharingCapture()
  private let endings: ScreenCaptureEndings
  private let peer: ScreenSharingV2HostLink
  private let connection: ScreenConnection
  private let token = ScreenSharingHostChallenges.randomHex()
  let indicator = ScreenSharingHostIndicator()
  private(set) var input: ScreenRemoteInput?
  private var target: ScreenTarget?
  private var observers: [NSObjectProtocol] = []
  private var sound: ScreenSharingHostAudioStream?
  private var cursor: ScreenSharingHostCursorStream?
  private var assertion: ScreenSharingDisplaySleepAssertion?
  private var task: Task<Void, Never>?

  init(ticket: UInt64, start: ScreenDevices.Start, endings: ScreenCaptureEndings) throws {
    self.ticket = ticket
    self.endings = endings
    self.start = start
    guard let uuid = CFUUIDCreateFromString(nil, start.display.id as CFString) else { throw CancellationError() }
    let id = CGDisplayGetDisplayIDFromUUID(uuid)
    guard id != 0, CGDisplayIsOnline(id) != 0 else { throw CancellationError() }
    display = ScreenSharingSharedDisplay(id, bounds: { CGDisplayBounds($0) })
    let configuration = try ScreenSharingV2Profile.captureConfiguration(
      width: start.display.width, height: start.display.height)
    peer = ScreenSharingV2HostLink(configuration: configuration, metrics: ScreenSharingMetrics()) { config, metrics in
      guard start.codec != "h264" else {
        return try ScreenSharingVideoToolboxTileEncoder(
          configuration: config, layout: ScreenSharingV2Profile.tileLayout(for: config),
          metrics: metrics, longTermReferences: false, codec: .h264)
      }
      return try await ScreenSharingV2Encoders.make(
        .forViewer(chroma: start.chroma), configuration: config, metrics: metrics)
    }
    connection = ScreenConnection(id: ticket, viewer: start.viewer.key, token: token) { [token] data in
      guard let address = try? JSONDecoder().decode(ServerScreenSharingMediaAddress.self, from: data) else { return }
      let grant = ServerScreenSharingMediaGrant(
        endpointId: address.endpointId, relayUrl: address.relayUrl, directAddrs: address.directAddrs, token: token)
      ScreenEvents.send(.init(ticket: ticket, kind: "offer", media: grant))
    }
  }

  private func subscriptions() {
    input = ScreenRemoteInput(ticket: ticket, display: display, peer: peer)
    sound = ScreenSharingHostAudioStream(
      channel: peer.linkChannels.audio, sendPacket: { [send = peer.sendDatagram] in send(.audio, $0.encoded()) },
      tap: capture.audio, metrics: peer.metrics, isStopping: { [weak self] in self?.task == nil },
      setCapturesAudio: { [weak self] enabled in
        Task { try? await self?.capture.setCapturesAudio(enabled) }
      })
    cursor = ScreenSharingHostCursorStream(
      channel: peer.linkChannels.cursor, display: display, metrics: peer.metrics,
      isStopping: { [weak self] in self?.task == nil },
      setShowsCursor: { [weak self] visible in
        Task { try? await self?.capture.setShowsCursor(visible) }
      })
  }

  func listen() {
    activity.isHosting = true
    observe()
    subscriptions()
    let target = ScreenTarget(
      ticket: ticket, display: display, physical: start.display, capture: capture, peer: peer,
      release: { [weak self] in self?.input?.release() }, failed: { [weak self] in self?.stop("failed") })
    self.target = target
    peer.onConnectionChanged = { [weak self] status in if status == "failed" { self?.stop() } }
    task = Task {
      do {
        try connection.listen()
        try await peer.accept(connection) { [token] candidate in
          ScreenSharingHostChallenges.token(token, matches: candidate) ? nil : "Screen sharing ended."
        }
        try Task.checkCancellation()
        await endings.settled()
        try Task.checkCancellation()
        capture.pixelFormat = peer.sourcePixelFormat
        try await target.begin()
        try Task.checkCancellation()
        assertion = ScreenSharingDisplaySleepAssertion(reason: "Codevisor Screen Sharing")

        ScreenEvents.send(.init(ticket: ticket, kind: "viewing"))
      } catch { stop() }
    }
  }

  private func observe() {
    let reasons = [
      (NSWorkspace.screensDidSleepNotification, "display-asleep"),
      (NSWorkspace.sessionDidResignActiveNotification, "session-switched"),
    ]
    for (name, reason) in reasons {
      let center = NSWorkspace.shared.notificationCenter
      observers.append(
        center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.stop(reason) }
        })
    }
  }

  func change(to display: ServerScreenSharingDisplay) {
    target?.change(display)
  }

  func show() {
    guard task != nil else { return }
    indicator.show(display: start.display.name, viewer: start.viewer.name) { [weak self] in
      self?.stop("stopped-on-host")
    }
  }

  func stop(_ reason: String = "ended") {
    guard let task else { return }
    self.task = nil
    task.cancel()
    for observer in observers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    observers.removeAll()
    let target = target
    target?.stop()
    self.target = nil
    input?.stop()
    input = nil
    sound?.detachCapture()
    sound = nil
    indicator.hide()
    assertion = nil
    activity.isHosting = false
    cursor?.stopPublishing()
    cursor = nil
    peer.close()
    connection.close()
    endings.add { [capture] in
      _ = await ScreenSharingCaptureStallRecovery.stop { try await capture.stop() }
      target?.removeTemporary()
    }
    ScreenEvents.send(.init(ticket: ticket, kind: reason))
  }
}
