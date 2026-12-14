#if os(iOS)
  import AppIntents

  public struct EndVoiceCallIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "End Call"

    public init() {}

    public func perform() async throws -> some IntentResult {
      await MainActor.run { VoiceCallActivityActions.end() }
      return .result()
    }
  }
#endif
