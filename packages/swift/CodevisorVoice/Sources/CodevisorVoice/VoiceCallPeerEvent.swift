import Foundation

enum VoiceCallPeerEvent: Sendable {
  case gathered
  case connected
  case failed
  case message(Data)
}
