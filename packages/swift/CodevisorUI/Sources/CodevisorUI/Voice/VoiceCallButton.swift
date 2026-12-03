import CodevisorCore
import SwiftUI

public struct VoiceCallButton: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.callableBot) private var bot
  @ClientPreference(FeatureFlag.voice.preferenceKey, default: false) private var isVoiceOn
  private let metrics: VoiceCallMetrics

  public init(metrics: VoiceCallMetrics) {
    self.metrics = metrics
  }

  public var body: some View {
    if isVoiceOn, let bot {
      Button {
        Task { await environment.voiceCalls.start(with: bot) }
      } label: {
        VoiceCallButtonLabel(systemImage: "phone.fill", metrics: metrics)
      }
      .buttonStyle(.plain)
      .glassEffect(.regular.interactive(), in: .circle)
      .help("Call \(bot.name)")
      .accessibilityLabel("Call \(bot.name)")
    }
  }
}
