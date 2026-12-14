import CodevisorCore
import SwiftUI

public struct VoiceCallBar<Avatar: View>: View {
  private static var avatarSize: CGFloat { 36 }

  private let call: VoiceCall
  private let calls: VoiceCallCenter
  private let avatar: (CGFloat) -> Avatar

  public init(call: VoiceCall, calls: VoiceCallCenter, @ViewBuilder avatar: @escaping (CGFloat) -> Avatar) {
    self.call = call
    self.calls = calls
    self.avatar = avatar
  }

  public var body: some View {
    HStack(spacing: 10) {
      avatar(Self.avatarSize)
        .frame(width: Self.avatarSize, height: Self.avatarSize)
      VoiceCallWaveform(call: call, levels: calls.levels)
      VoiceCallButtons(call: call, calls: calls, height: 36, endWidth: 36)
    }
    .padding(8)
    .glassEffect(.regular, in: .capsule)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("voice.call.bar")
  }
}
