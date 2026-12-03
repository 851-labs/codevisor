import CodevisorCore
import SwiftUI

struct VoiceCallControls: View {
  private static let spacing: CGFloat = 12

  let call: VoiceCall
  let metrics: VoiceCallMetrics
  let onToggleMute: () -> Void
  let onEnd: () -> Void

  var body: some View {
    HStack(spacing: Self.spacing) {
      VoiceCallMuteButton(call: call, metrics: metrics, action: onToggleMute)
      endButton
      Color.clear
        .scaledFrame(width: metrics.diameter)
        .frame(height: 1)
    }
    .frame(maxWidth: .infinity)
    .accessibilityElement(children: .contain)
  }

  private var endButton: some View {
    Button(action: onEnd) {
      Image(systemName: "phone.down.fill")
        .font(metrics.symbol)
        .foregroundStyle(.white)
        .scaledFrame(width: metrics.endWidth, height: metrics.diameter)
        .contentShape(.capsule)
    }
    .buttonStyle(.plain)
    .glassEffect(.regular.tint(.red).interactive(), in: .capsule)
    .help("End call")
    .accessibilityLabel("End call")
    .accessibilityIdentifier("voice.call.end")
  }
}
