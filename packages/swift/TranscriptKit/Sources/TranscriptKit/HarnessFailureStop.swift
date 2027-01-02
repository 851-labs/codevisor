public enum HarnessFailureStop: String, Sendable {
  case forbidden
  case harnessFailed
  case notInstalled
}

extension AssistantTurn {
  public var harnessFailure: HarnessFailureStop? {
    stopKind.flatMap(HarnessFailureStop.init(rawValue:))
  }
}
