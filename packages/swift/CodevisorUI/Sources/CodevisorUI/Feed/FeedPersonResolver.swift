import CodevisorCore
import Foundation

@MainActor
struct FeedPersonResolver {
  let environment: AppEnvironment

  func name(of person: ServerFeedPerson) -> String {
    if person.isUser { return "You" }
    if let bot = bot(of: person) { return bot.name }
    guard let title = chat(of: person)?.title, !title.isEmpty else { return person.name }

    return title
  }

  func bot(of person: ServerFeedPerson) -> Bot? {
    guard let machineId = environment.feed.machineId(of: person),
      let botId = person.botId.flatMap(UUID.init(uuidString:))
    else { return nil }

    return environment.bots.bot(serverId: machineId, id: botId)
  }

  func chat(of person: ServerFeedPerson) -> ChatSession? {
    guard let machineId = environment.feed.machineId(of: person),
      let chatId = person.agentId.flatMap(UUID.init(uuidString:))
    else { return nil }

    return environment.projectList.session(chatId, serverId: machineId)
  }
}
