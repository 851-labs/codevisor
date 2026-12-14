import Foundation

@testable import CodevisorCore

@MainActor
final class FakeVoiceCallAudio: VoiceCallAudio {
  var onEnded: (@MainActor (String?) -> Void)?
  var onLevel: (@MainActor (VoiceCallLevel) -> Void)?
  private(set) var acceptedAnswer: String?
  private(set) var isMuted = false
  private(set) var isHungUp = false

  func offer() async throws -> String {
    "offer"
  }

  func accept(answer: String) async throws {
    acceptedAnswer = answer
  }

  func setMuted(_ isMuted: Bool) {
    self.isMuted = isMuted
  }

  func hangUp() {
    isHungUp = true
  }
}
