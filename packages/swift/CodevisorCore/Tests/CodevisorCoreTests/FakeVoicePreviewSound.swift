import Foundation

@testable import CodevisorCore

@MainActor
final class FakeVoicePreviewSound: VoicePreviewSound {
  private(set) var played: [Data] = []
  private(set) var isPlaying = false
  private var onFinished: (@MainActor () -> Void)?

  func play(_ audio: Data, onFinished: @escaping @MainActor () -> Void) throws {
    played.append(audio)
    isPlaying = true
    self.onFinished = onFinished
  }

  func stop() {
    isPlaying = false
    onFinished = nil
  }

  func finish() {
    isPlaying = false
    onFinished?()
  }
}
