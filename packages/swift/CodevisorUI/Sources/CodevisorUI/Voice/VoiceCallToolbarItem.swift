import CodevisorCore
import SwiftUI

public struct VoiceCallToolbarItem: ToolbarContent {
  public enum DuringCall {
    case showsControls
    case showsNothing
  }

  @Environment(AppEnvironment.self) private var environment
  @ClientPreference(FeatureFlag.voice.preferenceKey, default: false) private var isVoiceOn
  private let bot: Bot?
  private let placement: ToolbarItemPlacement
  private let duringCall: DuringCall

  public init(bot: Bot?, placement: ToolbarItemPlacement, duringCall: DuringCall) {
    self.bot = bot
    self.placement = placement
    self.duringCall = duringCall
  }

  public var body: some ToolbarContent {
    if let bot = shownBot {
      ToolbarItemGroup(placement: placement) {
        VoiceCallToolbarControls(bot: bot, calls: environment.voiceCalls)
      }
    }
  }

  private var shownBot: Bot? {
    guard isVoiceOn, let bot, !bot.isArchived, !isHiddenDuringCall(with: bot) else { return nil }
    return bot
  }

  private func isHiddenDuringCall(with bot: Bot) -> Bool {
    duringCall == .showsNothing && environment.voiceCalls.activeCall(with: bot) != nil
  }
}
