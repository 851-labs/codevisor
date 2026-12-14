#if os(iOS)
  import AppIntents

  public struct ToggleVoiceCallMuteIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Mute or Unmute Call"

    public init() {}

    public func perform() async throws -> some IntentResult {
      await MainActor.run { VoiceCallActivityActions.toggleMute() }
      return .result()
    }
  }
#endif
