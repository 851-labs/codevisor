import CodevisorCore
import SwiftUI

struct VoiceCallMuteButton: View {
  let call: VoiceCall
  let metrics: VoiceCallMetrics
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      VoiceCallButtonLabel(systemImage: call.isMuted ? "mic.slash.fill" : "mic.fill", metrics: metrics)
        .foregroundStyle(call.isMuted ? .red : .primary)
    }
    .buttonStyle(.plain)
    .glassEffect(.regular.interactive(), in: .circle)
    .disabled(call.phase == .connecting)
    .help(title)
    .accessibilityLabel(title)
    .accessibilityIdentifier("voice.call.mute")
  }

  private var title: String {
    call.isMuted ? "Unmute" : "Mute"
  }
}
