#if os(iOS)
  import ActivityKit
  import Foundation

  public struct VoiceCallActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
      public var isMuted: Bool
      public var liveSince: Date?

      public init(isMuted: Bool, liveSince: Date?) {
        self.isMuted = isMuted
        self.liveSince = liveSince
      }
    }

    public let botName: String
    public let mascot: Data?

    public init(botName: String, mascot: Data?) {
      self.botName = botName
      self.mascot = mascot
    }
  }
#endif
