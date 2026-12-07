import CodevisorCore
import SwiftUI

struct VoiceCallToolbarMuteButton: View {
  let call: VoiceCall
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Label(title, systemImage: call.isMuted ? "mic.slash" : "mic")
        .foregroundStyle(call.isMuted ? .red : .primary)
    }
    .disabled(call.phase == .connecting)
    .help(title)
    .accessibilityIdentifier("voice.call.mute")
  }

  private var title: String {
    call.isMuted ? "Unmute" : "Mute"
  }
}
