public enum ServerMcpConnectionState: Equatable, Sendable {
  case disconnected
  case connecting
  case connected
  case needsSetup
  case unavailable
  case needsAuthorization
  case expired
  case error
  case unknown(String)

  public init(rawValue: String) {
    switch rawValue {
    case "disconnected": self = .disconnected
    case "connecting": self = .connecting
    case "connected": self = .connected
    case "needsSetup": self = .needsSetup
    case "unavailable": self = .unavailable
    case "needsAuthorization": self = .needsAuthorization
    case "expired": self = .expired
    case "error": self = .error
    default: self = .unknown(rawValue)
    }
  }
}
