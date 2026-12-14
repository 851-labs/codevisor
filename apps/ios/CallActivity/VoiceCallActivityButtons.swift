import AppIntents
import CodevisorCallActivity
import SwiftUI

struct VoiceCallActivityButtons: View {
  let isMuted: Bool

  var body: some View {
    HStack(spacing: 10) {
      Button(intent: ToggleVoiceCallMuteIntent()) {
        Image(systemName: isMuted ? "mic.slash.fill" : "mic.fill")
          .frame(maxWidth: .infinity, minHeight: 28)
      }
      .tint(isMuted ? .red : .gray)
      .accessibilityLabel(isMuted ? "Unmute" : "Mute")
      Button(intent: EndVoiceCallIntent()) {
        Image(systemName: "phone.down.fill")
          .frame(maxWidth: .infinity, minHeight: 28)
      }
      .tint(.red)
      .accessibilityLabel("End call")
    }
    .buttonStyle(.borderedProminent)
    .buttonBorderShape(.capsule)
  }
}
