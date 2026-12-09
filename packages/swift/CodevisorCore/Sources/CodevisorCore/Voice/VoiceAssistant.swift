public enum VoiceAssistant {
  public static let agentId = "5ca11ed0-0000-4000-8000-000000000001"

  public static func isParticipant(_ participant: ServerThreadParticipant) -> Bool {
    participant.botId == nil && participant.agentId.lowercased() == agentId
  }

  public static func takesPart(in thread: ServerThread) -> Bool {
    thread.participants.contains(where: isParticipant)
  }
}
