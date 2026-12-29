public enum CloudSandboxHarness: String, CaseIterable, Sendable {
  case codex
  case claudeCode = "claude-code"
}

public struct CloudSandboxSignIn: Decodable, Sendable, Equatable, Identifiable {
  public let id: String
  public let harnessId: String
  public let label: String
  public internal(set) var selected: Bool?
}
