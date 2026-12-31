import CodevisorCore
import CodevisorUI
import SwiftUI

struct DetailNavigationToolbarItem: ToolbarContent {
  @ClientPreference(SidebarMode.preferenceKey, default: SidebarMode.code) private var storedMode
  @Environment(\.appIsCovered) private var appIsCovered
  @Environment(AppEnvironment.self) private var environment

  @SidebarSelectionRef var selection: SidebarSelection?
  let store: SessionStore?
  let newBot: () -> Void

  var body: some ToolbarContent {
    ToolbarItem(placement: .navigation) {
      if showsFeedPost {
        FeedBackButton { environment.feed.openThread = nil }
      } else if let openThread {
        BotThreadBackButton(thread: openThread)
      } else {
        BotComposeButton(onNewBot: newBot)
      }
    }
    .hidden(appIsCovered || !(showsFeedPost || showsBotButton))
  }

  private var showsFeedPost: Bool { selection == .feed && environment.feed.openThread != nil }

  private var showsBotButton: Bool { storedMode == .bots && !showsBotsEmptyState }

  private var showsBotsEmptyState: Bool {
    selection.showsNewChat && !BotListAvailability(environment: environment).hasBots
  }

  private var openThread: OpenBotThread? {
    guard case let .bot(serverId, botId) = selection,
      let bot = environment.bots.bot(serverId: serverId, id: botId),
      environment.botPages.hasOpenPage(bot)
    else { return nil }

    return OpenBotThread(botName: bot.name) { [store, botThreads = environment.botThreads] in
      guard let store else { return botThreads.closePage(of: bot) }

      store.closePage(of: bot)
    }
  }
}
