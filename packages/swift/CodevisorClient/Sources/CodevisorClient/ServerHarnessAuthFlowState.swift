public enum ServerHarnessAuthFlowState: Equatable, Sendable {
  case running
  case waiting
  case complete
  case error
  case unknown(String)

  public init(rawValue: String) {
    switch rawValue {
    case "running": self = .running
    case "waiting": self = .waiting
    case "complete": self = .complete
    case "error": self = .error
    default: self = .unknown(rawValue)
    }
  }
}
