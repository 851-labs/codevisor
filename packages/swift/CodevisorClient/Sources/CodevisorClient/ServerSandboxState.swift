public enum ServerSandboxState: Equatable, Sendable {
  case creating
  case bootstrapping
  case syncing
  case cloning
  case ready
  case destroying
  case failed
  case archived
  case unknown(String)

  public init(rawValue: String) {
    switch rawValue {
    case "creating": self = .creating
    case "bootstrapping": self = .bootstrapping
    case "syncing": self = .syncing
    case "cloning": self = .cloning
    case "ready": self = .ready
    case "destroying": self = .destroying
    case "failed": self = .failed
    case "archived": self = .archived
    default: self = .unknown(rawValue)
    }
  }
}
