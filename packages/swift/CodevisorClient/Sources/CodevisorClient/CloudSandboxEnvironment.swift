import Foundation

public struct CloudSandboxEnvironment: Decodable, Sendable, Equatable {
  public struct Plugin: Decodable, Sendable, Equatable {
    public let name: String
    public let enabled: Bool
  }

  public var signIns: [CloudSandboxSignIn]
  public let plugins: [Plugin]
  public let gitHosts: [String]

  public var canSaveGitHubToken: Bool {
    gitHosts.allSatisfy { $0.lowercased() == "github.com" }
  }

  public static func acceptsHTTPS(_ value: String) -> Bool {
    guard let url = URLComponents(string: value), url.scheme?.lowercased() == "https",
      let host = url.host, host.contains("."), url.user == nil, url.password == nil,
      url.fragment == nil, url.query == nil
    else { return false }
    return !value.contains(where: \.isWhitespace)
  }
}
