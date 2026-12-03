import Foundation

@MainActor
final class VoiceCallLine {
  let audio: any VoiceCallAudio
  let client: any CodevisorServerClienting
  var callId: String?

  init(audio: any VoiceCallAudio, client: any CodevisorServerClienting) {
    self.audio = audio
    self.client = client
  }

  func hangUpOnServer() {
    guard let callId else { return }

    self.callId = nil
    Task { [client] in try? await client.endVoiceCall(id: callId) }
  }
}
