import CodevisorCore
import SwiftUI

public struct VoiceCallComposerArea<Composer: View>: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.callableBot) private var bot
  private let metrics: VoiceCallMetrics
  private let composer: Composer

  public init(metrics: VoiceCallMetrics, @ViewBuilder composer: () -> Composer) {
    self.metrics = metrics
    self.composer = composer()
  }

  public var body: some View {
    if let bot, let call = environment.voiceCalls.activeCall(with: bot) {
      VoiceCallControls(
        call: call,
        metrics: metrics,
        onToggleMute: environment.voiceCalls.toggleMute,
        onEnd: environment.voiceCalls.end
      )
    } else {
      composer
    }
  }
}
