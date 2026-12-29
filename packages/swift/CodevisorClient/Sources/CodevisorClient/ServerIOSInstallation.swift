import Foundation

private struct ServerIOSInstallation: Decodable, Sendable {
  let url: URL?
}

extension CodevisorServerClient {
  public func iosInstallation(sessionId: UUID, buildId: UUID) async throws -> URL? {
    let path = "/v1/ios/builds/\(buildId.uuidString.lowercased())?sessionId=\(sessionId.uuidString.lowercased())"
    let reply: ServerIOSInstallation = try await get(path)
    guard let url = reply.url else { return nil }
    guard url.scheme == "https", url.host != nil, url.user == nil, url.password == nil,
      url.path.hasPrefix("/ios-install/"), url.lastPathComponent == "install"
    else { throw CodevisorServerClientError.invalidResponse }
    return url
  }
}

public extension CodevisorServerClienting {
  func iosInstallation(sessionId: UUID, buildId: UUID) async throws -> URL? {
    throw CodevisorServerClientError.invalidResponse
  }
}
