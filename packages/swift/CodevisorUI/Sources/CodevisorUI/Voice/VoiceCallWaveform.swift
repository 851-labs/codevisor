import CodevisorCore
import SwiftUI

struct VoiceCallWaveform: View {
  private static let barWidth: CGFloat = 2.5
  private static let spacing: CGFloat = 2.5
  private static let restingHeight: CGFloat = 3
  private static let fullHeight: CGFloat = 26
  private static let gain = 1.8

  let call: VoiceCall
  let levels: VoiceCallLevels

  var body: some View {
    HStack(spacing: Self.spacing) {
      ForEach(Array(samples.enumerated()), id: \.offset) { _, sample in
        Capsule()
          .fill(tint(of: sample))
          .frame(width: Self.barWidth, height: height(of: sample))
      }
    }
    .frame(maxWidth: .infinity, minHeight: Self.fullHeight, maxHeight: Self.fullHeight)
    .animation(.easeOut(duration: 0.12), value: levels.recent)
    .accessibilityHidden(true)
  }

  private var samples: [VoiceCallLevel] {
    let quiet = Array(repeating: VoiceCallLevel.silent, count: VoiceCallLevels.recentSamples - levels.recent.count)
    return quiet + levels.recent
  }

  private func heard(_ sample: VoiceCallLevel) -> Double {
    if sample.speaker >= VoiceCallLevels.speakingFloor { return sample.speaker }
    return call.isMuted ? 0 : sample.microphone
  }

  private func tint(of sample: VoiceCallLevel) -> Color {
    if sample.speaker >= VoiceCallLevels.speakingFloor { return .orange }
    return heard(sample) == 0 ? Color.secondary.opacity(0.5) : .accentColor
  }

  private func height(of sample: VoiceCallLevel) -> CGFloat {
    let loudness = min(1, heard(sample).squareRoot() * Self.gain)
    return Self.restingHeight + (Self.fullHeight - Self.restingHeight) * loudness
  }
}
