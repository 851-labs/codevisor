public enum LocalDataUpgradeState: Equatable, Sendable {
  case running
  case completed
  case failed
  case unknown(String)

  public init(rawValue: String) {
    switch rawValue {
    case "running": self = .running
    case "completed": self = .completed
    case "failed": self = .failed
    default: self = .unknown(rawValue)
    }
  }
}
