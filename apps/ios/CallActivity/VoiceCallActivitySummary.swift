import CodevisorCallActivity
import SwiftUI

struct VoiceCallActivitySummary: View {
  let botName: String
  let state: VoiceCallActivityAttributes.ContentState

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(botName)
        .font(.headline)
        .lineLimit(1)
      status
        .font(.subheadline)
        .foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private var status: some View {
    if state.liveSince == nil {
      Text("Connecting")
    } else {
      HStack(spacing: 4) {
        Text(state.isMuted ? "Muted" : "On a call")
        Text("·")
        VoiceCallActivityClock(liveSince: state.liveSince, alignment: .leading)
      }
    }
  }
}
