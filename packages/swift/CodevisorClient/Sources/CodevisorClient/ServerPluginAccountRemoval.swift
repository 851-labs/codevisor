public struct ServerPluginAccountRemoval: Decodable, Sendable {
  public let removed: Bool
  public let personalGitHubInstallation: String?

  public var personalGitHubRemovalConfirmed: Bool {
    personalGitHubInstallation == "uninstalled" || personalGitHubInstallation == "absent"
  }
}
