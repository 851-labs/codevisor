import CodevisorCore
import SwiftUI

public struct VoiceCallPill<Avatar: View, Handle: View>: View {
  private static var avatarSize: CGFloat { 36 }

  private let calls: VoiceCallCenter
  private let avatar: (VoiceCall, CGFloat) -> Avatar
  private let handle: (VoiceCall) -> Handle

  public init(
    calls: VoiceCallCenter,
    @ViewBuilder avatar: @escaping (VoiceCall, CGFloat) -> Avatar,
    @ViewBuilder handle: @escaping (VoiceCall) -> Handle
  ) {
    self.calls = calls
    self.avatar = avatar
    self.handle = handle
  }

  public var body: some View {
    if let call = calls.call, let status = calls.status {
      HStack(spacing: 8) {
        summary(of: call, status: status)
          .overlay { handle(call) }
        VoiceCallButtons(call: call, calls: calls, height: 32, endWidth: 48)
      }
      .padding(.leading, 8)
      .padding(.trailing, 10)
      .padding(.vertical, 8)
      .background(.regularMaterial, in: .capsule)
      .overlay { Capsule().strokeBorder(.separator, lineWidth: 0.5) }
      .shadow(color: .black.opacity(0.22), radius: 12, y: 5)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("voice.call.pill")
    }
  }

  private func summary(of call: VoiceCall, status: VoiceCallStatus) -> some View {
    HStack(spacing: 8) {
      avatar(call, Self.avatarSize)
        .frame(width: Self.avatarSize, height: Self.avatarSize)
      VStack(alignment: .leading, spacing: 1) {
        Text(call.botName)
          .font(.system(size: 13, weight: .semibold))
          .lineLimit(1)
        VoiceCallStatusLine(call: call, status: status)
      }
      VoiceCallLevelBars(call: call, levels: calls.levels)
        .padding(.horizontal, 4)
    }
  }
}
