import CodevisorCallActivity
import SwiftUI

struct VoiceCallActivityBanner: View {
  let attributes: VoiceCallActivityAttributes
  let state: VoiceCallActivityAttributes.ContentState

  var body: some View {
    HStack(spacing: 12) {
      VoiceCallActivityAvatar(mascot: attributes.mascot, size: 52)
        .font(.title2)
      VoiceCallActivitySummary(botName: attributes.botName, state: state)
      VoiceCallActivityButtons(isMuted: state.isMuted)
        .frame(width: 132)
    }
    .foregroundStyle(.white)
    .padding(16)
  }
}
