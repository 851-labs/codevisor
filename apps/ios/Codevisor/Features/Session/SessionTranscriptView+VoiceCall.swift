import CodevisorCore
import CodevisorUI
import SwiftUI

extension SessionTranscriptView {
  private static var voiceCallBarGap: CGFloat { 6 }

  var topContentClearance: CGFloat {
    topChromeClearance + (activeVoiceCall == nil ? 0 : voiceCallBarHeight + Self.voiceCallBarGap * 2)
  }

  @ViewBuilder var voiceCallBar: some View {
    if let bot = openBot, let call = activeVoiceCall {
      VoiceCallBar(call: call, calls: environment.voiceCalls) { size in
        BotAvatar(bot: bot, size: size)
      }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        voiceCallBarHeight = $0
      }
      .padding(.horizontal, 12)
      .padding(.top, topChromeClearance + Self.voiceCallBarGap)
      .transition(.opacity)
    }
  }

  @ToolbarContentBuilder var voiceCallTimer: some ToolbarContent {
    VoiceCallTimerToolbarItem(besides: openBot, placement: .topBarTrailing) { returnToVoiceCall?() }
  }

  private var activeVoiceCall: VoiceCall? {
    openBot.flatMap(environment.voiceCalls.activeCall(with:))
  }
}
