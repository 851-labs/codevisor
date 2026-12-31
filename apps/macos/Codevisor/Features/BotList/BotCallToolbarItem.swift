import CodevisorCore
import CodevisorUI
import SwiftUI

struct BotCallToolbarItem: ToolbarContent {
  @Environment(\.appIsCovered) private var appIsCovered
  @Environment(AppEnvironment.self) private var environment

  @SidebarSelectionRef var selection: SidebarSelection?

  var body: some ToolbarContent {
    ToolbarSpacer(.flexible)
    VoiceCallToolbarItem(bot: shownBot, placement: .primaryAction)
  }

  private var shownBot: Bot? {
    guard !appIsCovered, case let .bot(serverId, botId) = selection,
      let bot = environment.bots.bot(serverId: serverId, id: botId),
      environment.botPages.showsConversation(of: bot)
    else { return nil }
    return bot
  }
}
