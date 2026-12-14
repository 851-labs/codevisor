public struct VoiceCallLevel: Equatable, Sendable {
  public static let silent = VoiceCallLevel(microphone: 0, speaker: 0)

  public let microphone: Double
  public let speaker: Double

  public init(microphone: Double, speaker: Double) {
    self.microphone = microphone
    self.speaker = speaker
  }
}
