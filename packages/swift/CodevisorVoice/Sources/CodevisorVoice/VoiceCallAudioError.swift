import Foundation

public enum VoiceCallAudioError: LocalizedError, Equatable {
  case noMicrophone
  case microphoneDenied
  case notReady
  case notConnected
  case failed(String)

  #if os(macOS)
    private static let settingsApp = "System Settings"
    private static let device = "This Mac"
  #else
    private static let settingsApp = "Settings"
    private static let device = "This device"
  #endif

  public var errorDescription: String? {
    switch self {
    case .noMicrophone:
      "\(Self.device) has no microphone to call with. Connect one, then try again."
    case .microphoneDenied:
      "Codevisor can't use the microphone. Allow it in \(Self.settingsApp), under Privacy & Security, then Microphone."
    case .notReady:
      "The call couldn't start. Try again."
    case .notConnected:
      "Couldn't connect to OpenAI. Check your internet connection, then try again."
    case let .failed(message):
      "The call couldn't start: \(message)"
    }
  }
}
