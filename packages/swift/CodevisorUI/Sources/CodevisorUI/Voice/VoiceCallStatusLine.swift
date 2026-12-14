import CodevisorCore
import SwiftUI

struct VoiceCallStatusLine: View {
  let call: VoiceCall
  let status: VoiceCallStatus

  private static let widest = "\(VoiceCallStatus.connecting.title) · 00:00"

  var body: some View {
    Text(Self.widest)
      .hidden()
      .overlay(alignment: .leading) { line }
      .font(.system(size: 11))
      .monospacedDigit()
      .foregroundStyle(.secondary)
      .lineLimit(1)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("voice.call.status")
  }

  private var line: some View {
    HStack(spacing: 4) {
      Text(status.title)
      if let liveSince = call.liveSince {
        Text("·")
        Text(liveSince, style: .timer)
      }
    }
    .fixedSize()
  }
}
