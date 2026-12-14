@MainActor
public enum VoiceCallActivityActions {
  public static var end: @MainActor () -> Void = {}
  public static var toggleMute: @MainActor () -> Void = {}
}
