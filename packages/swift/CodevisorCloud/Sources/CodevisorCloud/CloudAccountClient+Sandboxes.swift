import CodevisorClient
import Foundation

extension CloudAccountClienting {
  public func sandboxRequest(path: String, method: String, body: Data?, token: String) async throws -> (Data, Int) {
    throw CloudAccountClientError.invalidResponse
  }
}

extension CloudAccountClient {
  public func sandboxRequest(path: String, method: String, body: Data?, token: String) async throws -> (Data, Int) {
    var request = URLRequest(url: try sandboxURL(path))
    request.httpMethod = method
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    if let body {
      request.httpBody = body
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (data, response) = try await sendRequest(request)
    guard let httpResponse = response as? HTTPURLResponse else { throw CloudAccountClientError.invalidResponse }
    return (data, httpResponse.statusCode)
  }
}

extension CloudAccountController {
  public var sandboxClient: CloudSandboxClient? {
    guard state.isSignedIn, storedToken != nil else { return nil }
    return CloudSandboxClient { [client, weak self, authenticationRevision] method, path, body in
      guard let token = await self?.sandboxToken(for: authenticationRevision) else {
        throw CloudAccountClientError.missingToken
      }
      return try await client.sandboxRequest(path: path, method: method, body: body, token: token)
    }
  }

  private func sandboxToken(for revision: UInt64) -> String? {
    guard state.isSignedIn, revision == authenticationRevision else { return nil }
    return storedToken
  }

  public var appDeviceIdentity: CloudAppDeviceIdentity? {
    guard state.isSignedIn else { return nil }
    return try? credentialStore.ensureAppDeviceIdentity()
  }
}
