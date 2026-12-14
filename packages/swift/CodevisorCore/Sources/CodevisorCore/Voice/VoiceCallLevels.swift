import Observation

@MainActor
@Observable
public final class VoiceCallLevels {
  public static let speakingFloor = 0.01
  public static let pauseSamples = 6
  public static let recentSamples = 36

  public private(set) var level = VoiceCallLevel.silent
  public private(set) var isBotSpeaking = false
  public private(set) var recent: [VoiceCallLevel] = []
  @ObservationIgnored private var quietSamples = 0

  public init() {}

  public func take(_ sample: VoiceCallLevel) {
    level = sample
    recent = Array((recent + [sample]).suffix(Self.recentSamples))
    quietSamples = sample.speaker >= Self.speakingFloor ? 0 : quietSamples + 1
    let isSpeaking = sample.speaker >= Self.speakingFloor || (isBotSpeaking && quietSamples < Self.pauseSamples)
    if isSpeaking != isBotSpeaking { isBotSpeaking = isSpeaking }
  }

  public func reset() {
    level = .silent
    recent = []
    quietSamples = 0
    isBotSpeaking = false
  }
}
