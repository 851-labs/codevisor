import Foundation

@testable import CodevisorCore

extension SyncFakeServerClient {
  var endedVoiceCalls: [String] {
    lock.withLock { _endedVoiceCalls }
  }

  func startVoiceCall(_ request: ServerStartVoiceCallRequest) async throws -> ServerVoiceCall {
    guard let voiceCallHandler else { throw CodevisorServerClientError.invalidResponse }
    return try await voiceCallHandler(request)
  }

  var previewedVoices: [String] {
    lock.withLock { _previewedVoices }
  }

  func startVoicePreview(_ request: ServerStartVoicePreviewRequest) async throws -> ServerVoicePreview {
    lock.withLock { _previewedVoices.append(request.voice) }
    guard let voicePreviewHandler else {
      return ServerVoicePreview(voice: request.voice, audio: Data(request.voice.utf8))
    }
    return try await voicePreviewHandler(request)
  }

  func endVoiceCall(id: String) async throws {
    lock.withLock { _endedVoiceCalls.append(id) }
    voiceCallEnded.signal()
  }
}
