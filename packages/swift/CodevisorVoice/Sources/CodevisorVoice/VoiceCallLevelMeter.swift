import CodevisorCore
import Foundation
@preconcurrency import WebRTC

@MainActor
final class VoiceCallLevelMeter {
  private static let interval: Duration = .milliseconds(100)
  private static let microphone = "media-source"
  private static let speaker = "inbound-rtp"

  private var reading: Task<Void, Never>?

  func start(on peer: RTCPeerConnection, report: @escaping @MainActor (VoiceCallLevel) -> Void) {
    stop()
    reading = Task { [weak peer] in
      while !Task.isCancelled, let peer {
        report(await Self.level(of: peer))
        try? await Task.sleep(for: Self.interval)
      }
    }
  }

  func stop() {
    reading?.cancel()
    reading = nil
  }

  private static func level(of peer: RTCPeerConnection) async -> VoiceCallLevel {
    await withCheckedContinuation { continuation in
      peer.statistics { report in
        continuation.resume(
          returning: VoiceCallLevel(
            microphone: loudest(microphone, in: report), speaker: loudest(speaker, in: report)))
      }
    }
  }

  private nonisolated static func loudest(_ type: String, in report: RTCStatisticsReport) -> Double {
    report.statistics.values
      .filter { $0.type == type && $0.values["kind"] as? String == "audio" }
      .compactMap { ($0.values["audioLevel"] as? NSNumber)?.doubleValue }
      .max() ?? 0
  }
}
