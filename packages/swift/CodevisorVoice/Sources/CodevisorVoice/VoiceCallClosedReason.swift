import Foundation

enum VoiceCallClosedReason {
  private static let messages = [
    "expired": "The call timed out.",
    "content": "OpenAI ended the call.",
    "remote_hangup": "The call's connection was lost.",
    "connection_lost": "The call's connection was lost.",
  ]

  static func closing(_ event: Data) -> String?? {
    guard let fields = try? JSONSerialization.jsonObject(with: event) as? [String: Any],
      fields["type"] as? String == "session.closed"
    else { return nil }
    return .some((fields["reason"] as? String).flatMap { messages[$0] })
  }
}
