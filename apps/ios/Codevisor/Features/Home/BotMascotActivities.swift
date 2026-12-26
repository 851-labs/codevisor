import CodevisorCore
import CodevisorUI

struct BotMascotActivities {
  let environment: AppEnvironment

  func of(_ bot: Bot) -> BotMascotActivity {
    guard let session = environment.projectList.session(bot.sessionId, serverId: bot.serverId) else {
      return .resting
    }

    let statuses = HomeSidebarStatusSource(environment: environment)
    let agents = environment.projectList
    return BotMascotActivity(
      isInTurn: statuses.isWorking(session),
      isTalkingToAgent: session.talkingToAgent,
      hasWorkingAgents: agents.hasAgents(startedBy: session) { statuses.isWorking($0) },
      hasAgentsWaitingOnYou: agents.hasAgents(startedBy: session) { $0.sidebarState == .waitingForUser },
      hasMessages: session.latestBotMessage != nil
    )
  }

  func read() {
    BotMascotActivitySource.shared.read { of($0) }
  }
}
