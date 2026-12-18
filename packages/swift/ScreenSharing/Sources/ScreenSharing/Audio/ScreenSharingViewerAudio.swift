import Foundation
import Synchronization

@MainActor
package final class ScreenSharingViewerAudio {
  package final class Sink: Sendable {
    private let player = Mutex<ScreenSharingAudioPlayer?>(nil)
    private let packets = Atomic(0)

    var packetsReceived: Int { packets.load(ordering: .relaxed) }

    func set(_ player: ScreenSharingAudioPlayer?) {
      self.player.withLock { $0 = player }
    }

    package func receive(_ packet: ScreenSharingAudioPacket) {
      packets.add(1, ordering: .relaxed)
      player.withLock { $0 }?.receive(packet)
    }
  }

  static let baseDelay = 0.04
  static let maximumMargin = 0.12

  package let sink = Sink()
  private let channel: any ScreenSharingMessageChannel<ScreenSharingAudioMessage>
  private let metrics: ScreenSharingMetrics
  private var player: ScreenSharingAudioPlayer?
  private var ready = false
  private var subscribed = false
  private var volume: Float = 1
  private var tuning: Task<Void, Never>?

  package init(channel: any ScreenSharingMessageChannel<ScreenSharingAudioMessage>, metrics: ScreenSharingMetrics) {
    self.channel = channel
    self.metrics = metrics
    channel.onMessage = { [sink] message in
      if case .packet(let packet) = message { sink.receive(packet) }
    }
    channel.onAvailabilityChanged = { [weak self] available in
      if available { self?.subscribe() } else { self?.subscribed = false }
    }
  }

  package func setEnabled(_ enabled: Bool) {
    guard enabled else { return stop() }
    guard player == nil else { return subscribe() }

    do {
      let player = try ScreenSharingAudioPlayer(targetDelay: Self.baseDelay)
      self.player = player
      player.setVolume(volume)
      player.start(
        ready: { [weak self] in
          Task { @MainActor in self?.outputStarted(player) }
        },
        failed: { [weak self] error in
          Task { @MainActor in self?.outputFailed(player, error) }
        }
      )
    } catch {
      metrics.label("audioError", error.localizedDescription)
    }
  }

  package func setVolume(_ volume: Float) {
    self.volume = min(1, max(0, volume))
    player?.setVolume(self.volume)
  }

  package func stop() {
    ready = false
    if subscribed { channel.send(.unsubscribe) }
    subscribed = false
    tuning?.cancel()
    tuning = nil
    sink.set(nil)
    player?.stop()
    player = nil
  }

  static func margin(_ margin: Double, newUnderruns: Int) -> Double {
    newUnderruns > 0 ? min(maximumMargin, margin + 0.01 * Double(newUnderruns)) : max(0, margin - 0.002)
  }

  private func subscribe() {
    guard ready, !subscribed, channel.isAvailable else { return }

    subscribed = channel.send(.subscribe)
  }

  private func outputStarted(_ started: ScreenSharingAudioPlayer) {
    guard player === started else { return }

    sink.set(started)
    ready = true
    subscribe()
    tuning = Task { [weak self] in await self?.tune() }
  }

  private func outputFailed(_ failed: ScreenSharingAudioPlayer, _ error: any Error) {
    guard player === failed else { return }

    metrics.label("audioError", error.localizedDescription)
    stop()
  }

  private func tune() async {
    var margin = 0.0
    var underruns = 0
    while !Task.isCancelled {
      do { try await Task.sleep(for: .seconds(1)) } catch { return }
      guard let player else { return }

      let buffer = player.statistics
      margin = Self.margin(margin, newUnderruns: buffer.underruns - underruns)
      underruns = buffer.underruns
      player.setTargetDelay(Self.baseDelay + margin)
      guard sink.packetsReceived > 0 else { continue }

      metrics.label("audioTargetDelayMs", String(Int((Self.baseDelay + margin) * 1000)))
      metrics.label(
        "audio",
        "buffered \(buffer.buffered) frames, underruns \(buffer.underruns), lost \(buffer.lost), dropped \(buffer.dropped)"
      )
    }
  }
}
