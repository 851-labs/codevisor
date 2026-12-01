import Foundation

struct CachedBotConversation: Equatable, Sendable {
  var messages: [ServerBotMessage]
  var hasOlder: Bool
}
