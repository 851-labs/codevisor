import Foundation

private struct ServerIOSInstallation: Decodable, Sendable {
  let url: URL?
}

extension CodevisorServerClient {
  public func downloadIOSBuild(sessionId: UUID, buildId: UUID) async throws -> URL {
    let path = installationPath(sessionId, buildId)
    let reply: ServerIOSInstallation = try await send(path, method: "POST", body: EmptyBody(), timeout: 600)
    guard let page = try installationURL(reply), let url = installerURL(for: page) else {
      throw CodevisorServerClientError.invalidResponse
    }
    return url
  }

  public func iosInstallation(sessionId: UUID, buildId: UUID) async throws -> URL? {
    try installationURL(await get(installationPath(sessionId, buildId)))
  }

  private func installationPath(_ sessionId: UUID, _ buildId: UUID) -> String {
    "/v1/ios/builds/\(buildId.uuidString.lowercased())?sessionId=\(sessionId.uuidString.lowercased())"
  }

  private func installerURL(for page: URL) -> URL? {
    let manifest = page.deletingLastPathComponent().appendingPathComponent("manifest.plist").absoluteString
    let unreserved = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
    guard let encoded = manifest.addingPercentEncoding(withAllowedCharacters: unreserved) else { return nil }
    return URL(string: "itms-services://?action=download-manifest&url=\(encoded)")
  }

  private func installationURL(_ reply: ServerIOSInstallation) throws -> URL? {
    guard let url = reply.url else { return nil }
    guard url.scheme == "https", url.host != nil, url.user == nil, url.password == nil,
      url.path.hasPrefix("/ios-install/"), url.lastPathComponent == "install"
    else { throw CodevisorServerClientError.invalidResponse }
    return url
  }
}

public extension CodevisorServerClienting {
  func downloadIOSBuild(sessionId: UUID, buildId: UUID) async throws -> URL {
    throw CodevisorServerClientError.invalidResponse
  }

  func iosInstallation(sessionId: UUID, buildId: UUID) async throws -> URL? {
    throw CodevisorServerClientError.invalidResponse
  }
}
