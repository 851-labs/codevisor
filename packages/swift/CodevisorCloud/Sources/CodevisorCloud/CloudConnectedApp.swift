import Foundation

public struct CloudConnectedApp: Codable, Identifiable, Equatable, Sendable {
  public var clientId: String
  public var name: String
  public var uri: String?
  public var connectedAt: String?

  public var id: String { clientId }

  public init(clientId: String, name: String, uri: String? = nil, connectedAt: String? = nil) {
    self.clientId = clientId
    self.name = name
    self.uri = uri
    self.connectedAt = connectedAt
  }

  public var connectedDate: Date? {
    guard let connectedAt else { return nil }
    return try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(connectedAt)
  }
}

public struct CloudConnectedApps: Decodable, Equatable, Sendable {
  public var apps: [CloudConnectedApp]
  public var mcpURL: String?

  public init(apps: [CloudConnectedApp], mcpURL: String? = nil) {
    self.apps = apps
    self.mcpURL = mcpURL
  }

  private enum CodingKeys: String, CodingKey {
    case apps
    case mcpURL = "mcpUrl"
  }
}

extension CloudAccountClienting {
  public func connectedApps(token: String) async throws -> CloudConnectedApps {
    throw CloudAccountClientError.invalidResponse
  }

  public func disconnectApp(clientId: String, token: String) async throws {
    throw CloudAccountClientError.invalidResponse
  }
}

extension CloudAccountClient {
  private static let connectedAppsPath = "/api/connected-apps"

  public func connectedApps(token: String) async throws -> CloudConnectedApps {
    let (data, _) = try await perform(Self.connectedAppsPath, token: token)
    do {
      return try JSONDecoder().decode(CloudConnectedApps.self, from: data)
    } catch {
      throw CloudAccountClientError.invalidResponse
    }
  }

  public func disconnectApp(clientId: String, token: String) async throws {
    let component = clientId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? clientId
    _ = try await perform("\(Self.connectedAppsPath)/\(component)", method: "DELETE", token: token)
  }
}

extension CloudAccountController {
  public func connectedApps() async throws -> CloudConnectedApps {
    guard let token = storedToken else { throw CloudAccountClientError.missingToken }
    return try await client.connectedApps(token: token)
  }

  public func disconnectApp(_ app: CloudConnectedApp) async throws {
    guard let token = storedToken else { throw CloudAccountClientError.missingToken }
    try await client.disconnectApp(clientId: app.clientId, token: token)
  }
}
