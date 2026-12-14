import CodevisorCore
import SwiftUI

struct VoiceCallTimerLabel: View {
  let call: VoiceCall

  var body: some View {
    if let liveSince = call.liveSince {
      Text(liveSince, style: .timer)
        .monospacedDigit()
        .fontWeight(.semibold)
    } else {
      Image(systemName: "phone.fill")
    }
  }
}
