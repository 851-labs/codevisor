public enum CapabilityCheck: String, Sendable {
  case known
  case recent
  case now
}

extension CodevisorServerClienting {
  public func lastKnownCapabilities(
    cwd: String,
    harnessId: String,
    configSelections: [String: String]
  ) async throws -> ServerCapabilities {
    try await capabilities(
      cwd: cwd,
      harnessId: harnessId,
      configSelections: configSelections,
      sessionId: nil,
      check: .known
    )
  }
}
