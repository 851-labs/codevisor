public enum VoiceCallStatus: Equatable, Sendable {
  case connecting
  case muted
  case speaking
  case listening

  public init(call: VoiceCall, isBotSpeaking: Bool) {
    if call.phase == .connecting {
      self = .connecting
    } else if isBotSpeaking {
      self = .speaking
    } else if call.isMuted {
      self = .muted
    } else {
      self = .listening
    }
  }

  public var title: String {
    switch self {
    case .connecting: "Connecting"
    case .muted: "Muted"
    case .speaking: "Speaking"
    case .listening: "Listening"
    }
  }
}
