public enum ServerUpdateRunPhase: Equatable, Sendable {
  case idle
  case pausing
  case updating
  case restarting
  case holding
  case continuing
  case unknown(String)

  public init(rawValue: String) {
    switch rawValue {
    case "idle": self = .idle
    case "pausing": self = .pausing
    case "updating": self = .updating
    case "restarting": self = .restarting
    case "holding": self = .holding
    case "continuing": self = .continuing
    default: self = .unknown(rawValue)
    }
  }
}
