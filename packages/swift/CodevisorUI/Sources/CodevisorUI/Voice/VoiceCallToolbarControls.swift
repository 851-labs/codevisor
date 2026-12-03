import CodevisorCore
import SwiftUI

struct VoiceCallToolbarControls: View {
  let bot: Bot
  let calls: VoiceCallCenter

  var body: some View {
    if let call = calls.activeCall(with: bot) {
      VoiceCallToolbarMuteButton(call: call, action: calls.toggleMute)
      VoiceCallToolbarEndButton(action: calls.end)
    } else {
      VoiceCallButton(bot: bot) {
        Task { await calls.start(with: bot) }
      }
    }
  }
}
