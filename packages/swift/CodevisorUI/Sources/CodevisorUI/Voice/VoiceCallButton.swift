import CodevisorCore
import SwiftUI

struct VoiceCallButton: View {
  let bot: Bot
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Label(title, systemImage: "phone.fill")
    }
    .help(title)
    .accessibilityIdentifier("voice.call.start")
  }

  private var title: String {
    "Call \(bot.name)"
  }
}
