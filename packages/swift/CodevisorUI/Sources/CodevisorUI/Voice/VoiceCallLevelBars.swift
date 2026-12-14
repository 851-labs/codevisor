import CodevisorCore
import SwiftUI

struct VoiceCallLevelBars: View {
  private static let weights: [Double] = [0.45, 0.8, 1, 0.7, 0.4]
  private static let barWidth: CGFloat = 3
  private static let spacing: CGFloat = 2.5
  private static let restingHeight: CGFloat = 3
  private static let fullHeight: CGFloat = 18
  private static let gain = 1.8

  let call: VoiceCall
  let levels: VoiceCallLevels

  var body: some View {
    HStack(spacing: Self.spacing) {
      ForEach(Self.weights.indices, id: \.self) { index in
        Capsule()
          .fill(tint)
          .frame(width: Self.barWidth, height: height(ofBar: index))
      }
    }
    .frame(height: Self.fullHeight)
    .animation(.easeOut(duration: 0.12), value: loudness)
    .accessibilityHidden(true)
  }

  private var heardLevel: Double {
    if levels.isBotSpeaking { return levels.level.speaker }
    return call.isMuted || call.phase == .connecting ? 0 : levels.level.microphone
  }

  private var loudness: Double {
    min(1, heardLevel.squareRoot() * Self.gain)
  }

  private var tint: Color {
    if levels.isBotSpeaking { return .orange }
    return loudness == 0 ? Color.secondary.opacity(0.5) : .accentColor
  }

  private func height(ofBar index: Int) -> CGFloat {
    Self.restingHeight + (Self.fullHeight - Self.restingHeight) * loudness * Self.weights[index]
  }
}
