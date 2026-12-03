import Foundation

public enum VoicePreviewSpeakerError: LocalizedError {
  case silent

  public var errorDescription: String? {
    "The voice couldn't be played on this device."
  }
}
