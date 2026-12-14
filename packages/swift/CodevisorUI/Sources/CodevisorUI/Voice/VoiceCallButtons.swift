import CodevisorCore
import SwiftUI

struct VoiceCallButtons: View {
  let call: VoiceCall
  let calls: VoiceCallCenter
  let height: CGFloat
  let endWidth: CGFloat

  var body: some View {
    VoiceCallPillButton(
      title: call.isMuted ? "Unmute" : "Mute",
      systemImage: call.isMuted ? "mic.slash.fill" : "mic.fill",
      size: CGSize(width: height, height: height),
      tint: call.isMuted ? .red : .primary,
      fill: AnyShapeStyle(.quaternary),
      action: calls.toggleMute
    )
    .disabled(call.phase == .connecting)
    .accessibilityIdentifier("voice.call.mute")
    VoiceCallPillButton(
      title: "End call", systemImage: "phone.down.fill", size: CGSize(width: endWidth, height: height),
      tint: .white, fill: AnyShapeStyle(.red), action: calls.end
    )
    .accessibilityIdentifier("voice.call.end")
  }
}
