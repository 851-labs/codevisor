import Foundation

@MainActor
public protocol VoicePreviewSound: AnyObject {
  func play(_ audio: Data, onFinished: @escaping @MainActor () -> Void) throws
  func stop()
}
