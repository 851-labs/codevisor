import CodevisorCore
import CodevisorUI
import SwiftUI

extension HomeView {
  func openBot(_ bot: Bot) {
    IOSNavigationDiagnostics.record("home.openBot", "bot=\(shortID(bot.id)) pathBefore=\(navigationPathSummary(path))")
    openRoute(.bot(serverId: bot.serverId, botId: bot.id))
  }

  var returnToVoiceCallAction: ReturnToVoiceCallAction {
    ReturnToVoiceCallAction(identity: HandlerIdentity("home.returnToVoiceCall")) { returnToVoiceCall() }
  }

  func returnToVoiceCall() {
    guard let call = environment.voiceCalls.call,
      let bot = environment.bots.bot(forSession: call.botSessionId, serverId: call.serverId)
    else { return }

    openBot(bot)
  }

  func setBotArchived(_ bot: Bot, _ isArchived: Bool) {
    if isArchived { closeBot(bot) }
    Task {
      do {
        try await environment.bots.setArchived(bot, isArchived)
      } catch {
        ErrorReporter.shared.report(isArchived ? "Couldn't archive bot" : "Couldn't unarchive bot", error: error)
      }
    }
  }

  func closeBot(_ bot: Bot) {
    let route = HomeRoute.bot(serverId: bot.serverId, botId: bot.id)
    guard path.contains(route) else { return }
    if layoutMode == .split {
      selectDetail(nil)
    } else {
      path.removeAll { $0 == route }
    }
  }
}
