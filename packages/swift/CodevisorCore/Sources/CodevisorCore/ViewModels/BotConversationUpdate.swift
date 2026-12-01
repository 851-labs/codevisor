import Foundation

enum BotConversationUpdate: Sendable {
  case newest(ServerBotConversationPage)
  case older(ServerBotConversationPage, before: Int)
  case message(ServerBotMessage)
}
