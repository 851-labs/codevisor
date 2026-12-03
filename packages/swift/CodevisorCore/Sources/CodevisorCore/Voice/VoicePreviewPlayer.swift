import Foundation
import Observation

@MainActor
@Observable
public final class VoicePreviewPlayer {
  public private(set) var playingVoice: String?
  public private(set) var isLoading = false
  public private(set) var errorMessage: String?
  @ObservationIgnored private let client: any CodevisorServerClienting
  @ObservationIgnored private let sound: any VoicePreviewSound
  @ObservationIgnored private var samples: [String: Data] = [:]
  @ObservationIgnored private var turn = 0

  public init(client: any CodevisorServerClienting, sound: any VoicePreviewSound) {
    self.client = client
    self.sound = sound
  }

  public func toggle(_ voice: String) async {
    let wasPlaying = playingVoice == voice
    stop()
    guard !wasPlaying else { return }

    await play(voice)
  }

  public func stop() {
    turn += 1
    sound.stop()
    playingVoice = nil
    isLoading = false
  }

  private func play(_ voice: String) async {
    let turn = self.turn
    playingVoice = voice
    isLoading = true
    errorMessage = nil

    do {
      let sample = try await sample(of: voice)
      guard self.turn == turn else { return }

      isLoading = false
      try sound.play(sample) { [weak self] in self?.finished(turn) }
    } catch {
      guard self.turn == turn else { return }

      stop()
      errorMessage = error.localizedDescription
    }
  }

  private func sample(of voice: String) async throws -> Data {
    if let kept = samples[voice] { return kept }

    let sample = try await client.startVoicePreview(ServerStartVoicePreviewRequest(voice: voice)).audio
    samples[voice] = sample
    return sample
  }

  private func finished(_ turn: Int) {
    guard self.turn == turn else { return }
    stop()
  }
}
