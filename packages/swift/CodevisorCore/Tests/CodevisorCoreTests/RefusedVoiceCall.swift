import Foundation

struct RefusedVoiceCall: LocalizedError {
  var errorDescription: String? { "Add an OpenAI API key in Settings, under Voice, to call a bot" }
}
