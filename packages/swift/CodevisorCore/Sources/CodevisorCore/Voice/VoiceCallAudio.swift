import Foundation

@MainActor
public protocol VoiceCallAudio: AnyObject {
  var onEnded: (@MainActor (String?) -> Void)? { get set }
  var onLevel: (@MainActor (VoiceCallLevel) -> Void)? { get set }

  func offer() async throws -> String
  func accept(answer: String) async throws
  func setMuted(_ isMuted: Bool)
  func hangUp()
}
