import Foundation

public struct ServerGitHubInstallation: Codable, Equatable, Identifiable, Sendable {
  public enum Kind: String, Codable, Sendable {
    case user, organization
  }

  public enum RepositorySelection: String, Codable, Sendable {
    case all, selected
  }

  public let id: String
  public let login: String
  public let kind: Kind
  public let avatarUrl: URL?
  public let repositorySelection: RepositorySelection
  public let suspended: Bool
}
