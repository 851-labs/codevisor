import CodevisorCore
import SwiftUI

public struct VoiceCallToolbarItem: ToolbarContent {
  @Environment(AppEnvironment.self) private var environment
  @ClientPreference(FeatureFlag.voice.preferenceKey, default: false) private var isVoiceOn
  private let bot: Bot?
  private let placement: ToolbarItemPlacement

  public init(bot: Bot?, placement: ToolbarItemPlacement) {
    self.bot = bot
    self.placement = placement
  }

  public var body: some ToolbarContent {
    if let bot = callableBot {
      ToolbarItem(placement: placement) {
        VoiceCallButton(bot: bot) {
          Task { await environment.voiceCalls.start(with: bot) }
        }
      }
    }
  }

  private var callableBot: Bot? {
    guard isVoiceOn, let bot, !bot.isArchived, environment.voiceCalls.activeCall(with: bot) == nil else { return nil }
    return bot
  }
}
