import AVFoundation
import CodevisorCore
import Foundation

@MainActor
public final class VoicePreviewSpeaker: NSObject, VoicePreviewSound {
  private var player: AVAudioPlayer?
  private var onFinished: (@MainActor () -> Void)?

  public func play(_ audio: Data, onFinished: @escaping @MainActor () -> Void) throws {
    stop()

    let player = try AVAudioPlayer(data: audio)
    player.delegate = self
    self.player = player
    self.onFinished = onFinished
    guard player.play() else {
      stop()
      throw VoicePreviewSpeakerError.silent
    }
  }

  public func stop() {
    player?.delegate = nil
    player?.stop()
    player = nil
    onFinished = nil
  }

  private func finish(_ finished: ObjectIdentifier) {
    guard let player, ObjectIdentifier(player) == finished else { return }

    let onFinished = onFinished
    stop()
    onFinished?()
  }
}

extension VoicePreviewSpeaker: AVAudioPlayerDelegate {
  public nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    let finished = ObjectIdentifier(player)
    Task { @MainActor in self.finish(finished) }
  }
}
