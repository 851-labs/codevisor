import CodevisorCore
import SwiftUI

public struct VoiceCallBar: View {
  @Environment(AppEnvironment.self) private var environment
  private let bot: Bot
  private let metrics: VoiceCallMetrics

  public init(bot: Bot, metrics: VoiceCallMetrics) {
    self.bot = bot
    self.metrics = metrics
  }

  public var body: some View {
    if let call = environment.voiceCalls.activeCall(with: bot) {
      VoiceCallControls(
        call: call,
        metrics: metrics,
        onToggleMute: environment.voiceCalls.toggleMute,
        onEnd: environment.voiceCalls.end
      )
    }
  }
}
