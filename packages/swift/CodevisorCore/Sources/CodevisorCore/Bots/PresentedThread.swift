import Foundation

public struct PresentedThread: Equatable, Sendable {
  public var conversation: TranscriptBotConversation
  public var hasOlder: Bool

  public init(conversation: TranscriptBotConversation, hasOlder: Bool) {
    self.conversation = conversation
    self.hasOlder = hasOlder
  }
}

extension TranscriptBotConversation {
  public static func thread(_ messages: [ServerThreadMessage], in thread: ServerThread) -> TranscriptBotConversation {
    let isVoiceChat = VoiceAssistant.takesPart(in: thread)
    return TranscriptBotConversation(
      messages: messages.map { isVoiceChat ? voiceChatMessage($0) : threadMessage($0) }, isWorking: false)
  }

  private static func threadMessage(_ message: ServerThreadMessage) -> TranscriptBotMessage {
    TranscriptBotMessage(
      id: message.id, sender: .bot, text: message.text,
      sentAt: ServerTimestamp.date(from: message.createdAt),
      author: TranscriptBotAuthor(
        id: message.from.botId ?? message.from.agentId,
        name: message.from.name,
        harnessId: message.from.harnessId))
  }

  private static func voiceChatMessage(_ message: ServerThreadMessage) -> TranscriptBotMessage {
    TranscriptBotMessage(
      id: message.id, sender: VoiceAssistant.isParticipant(message.from) ? .user : .bot, text: message.text,
      sentAt: ServerTimestamp.date(from: message.createdAt))
  }
}
