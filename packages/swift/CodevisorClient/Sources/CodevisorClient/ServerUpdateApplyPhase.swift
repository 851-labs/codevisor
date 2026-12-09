public enum ServerUpdateApplyPhase: Equatable, Sendable {
  case draining
  case installing
  case failed
  case unknown(String)

  public init(rawValue: String) {
    switch rawValue {
    case "draining": self = .draining
    case "installing": self = .installing
    case "failed": self = .failed
    default: self = .unknown(rawValue)
    }
  }
}
