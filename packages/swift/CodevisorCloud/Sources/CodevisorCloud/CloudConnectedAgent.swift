import Foundation

public struct CloudConnectedAgent: Codable, Identifiable, Equatable, Sendable {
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

public struct CloudConnectedAgents: Decodable, Equatable, Sendable {
  public var apps: [CloudConnectedAgent]
  public var mcpURL: String?

  public init(apps: [CloudConnectedAgent], mcpURL: String? = nil) {
    self.apps = apps
    self.mcpURL = mcpURL
  }

  private enum CodingKeys: String, CodingKey {
    case apps
    case mcpURL = "mcpUrl"
  }
}

extension CloudAccountClienting {
  public func connectedAgents(token: String) async throws -> CloudConnectedAgents {
    throw CloudAccountClientError.invalidResponse
  }

  public func disconnectAgent(clientId: String, token: String) async throws {
    throw CloudAccountClientError.invalidResponse
  }
}

extension CloudAccountClient {
  private static let connectedAgentsPath = "/api/connected-agents"

  public func connectedAgents(token: String) async throws -> CloudConnectedAgents {
    let (data, _) = try await perform(Self.connectedAgentsPath, token: token)
    do {
      return try JSONDecoder().decode(CloudConnectedAgents.self, from: data)
    } catch {
      throw CloudAccountClientError.invalidResponse
    }
  }

  public func disconnectAgent(clientId: String, token: String) async throws {
    let component = clientId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? clientId
    _ = try await perform("\(Self.connectedAgentsPath)/\(component)", method: "DELETE", token: token)
  }
}

extension CloudAccountController {
  public func connectedAgents() async throws -> CloudConnectedAgents {
    guard let token = storedToken else { throw CloudAccountClientError.missingToken }
    return try await client.connectedAgents(token: token)
  }

  public func disconnectAgent(_ app: CloudConnectedAgent) async throws {
    guard let token = storedToken else { throw CloudAccountClientError.missingToken }
    try await client.disconnectAgent(clientId: app.clientId, token: token)
  }
}
