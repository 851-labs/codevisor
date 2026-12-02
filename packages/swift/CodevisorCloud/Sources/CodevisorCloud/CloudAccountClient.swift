import CodevisorClient
import Foundation

public struct CloudInstanceInfo: Codable, Equatable, Sendable {
  public var service: String
  public var instance: String?
  public var version: String?
  public var protocols: [Int]?
  public var authProviders: [String]?
  public var endpoints: CloudEndpointAddresses?

  public init(
    service: String,
    instance: String? = nil,
    version: String? = nil,
    protocols: [Int]? = nil,
    authProviders: [String]? = nil,
    endpoints: CloudEndpointAddresses? = nil
  ) {
    self.service = service
    self.instance = instance
    self.version = version
    self.protocols = protocols
    self.authProviders = authProviders
    self.endpoints = endpoints
  }
}

public struct CloudMachine: Codable, Identifiable, Equatable, Sendable {
  public var deviceId: String
  public var name: String
  public var icon: String?
  public var os: String?
  public var appVersion: String?
  public var publicKey: String
  public var tunnel: CloudTunnelInfo?
  public var ephemeral: CloudEphemeralOrigin?
  public var online: Bool
  public var lastSeenAt: String

  public var id: String { deviceId }

  public init(
    deviceId: String,
    name: String,
    icon: String? = nil,
    os: String? = nil,
    appVersion: String? = nil,
    publicKey: String,
    tunnel: CloudTunnelInfo? = nil,
    ephemeral: CloudEphemeralOrigin? = nil,
    online: Bool,
    lastSeenAt: String
  ) {
    self.deviceId = deviceId
    self.name = name
    self.icon = icon
    self.os = os
    self.appVersion = appVersion
    self.publicKey = publicKey
    self.tunnel = tunnel
    self.ephemeral = ephemeral
    self.online = online
    self.lastSeenAt = lastSeenAt
  }
}

public struct CloudSessionUser: Equatable, Sendable {
  public var userId: String
  public var email: String?
  public var name: String?

  public init(userId: String, email: String? = nil, name: String? = nil) {
    self.userId = userId
    self.email = email
    self.name = name
  }
}

public enum CloudAccountClientError: Error, Equatable, Sendable, LocalizedError {
  case invalidURL(String)
  case invalidResponse
  case httpStatus(Int)
  case notACloudInstance
  case missingToken
  case recentSignInRequired
  case authenticationFailed(String)
  case emailNotVerified
  case emailDeliveryFailed

  public var errorDescription: String? {
    switch self {
    case let .invalidURL(url):
      "The server address “\(url)” isn't valid."
    case .invalidResponse:
      "The server sent an unexpected response. Try again in a moment."
    case let .httpStatus(status):
      status == 401
        ? "Your sign-in has expired. Sign in again."
        : "The server rejected the request (HTTP \(status))."
    case .notACloudInstance:
      "That server doesn't look like a Codevisor Cloud instance. Check the URL and try again."
    case .missingToken:
      "Sign-in didn't complete: the server didn't return a session token."
    case let .authenticationFailed(message):
      message
    case .emailNotVerified:
      "Verify your email to finish creating your account."
    case .emailDeliveryFailed:
      "Couldn't send your code. Please try again."
    case .recentSignInRequired:
      "Sign out and sign in again before deleting your Cloud account."
    }
  }
}

public protocol CloudAccountClienting: Sendable {
  func emailAuthentication(_ request: CloudEmailAuthRequest) async throws -> String?
  func pluginRequest(path: String, method: String, body: Data?, token: String?) async throws -> Data
  func discover() async throws -> CloudInstanceInfo
  func verifyOneTimeToken(_ ott: String) async throws -> String
  func generateOneTimeToken(token: String) async throws -> String
  func linkedProviders(token: String) async throws -> Set<CloudSignInProvider>
  func startAppleSignIn(link: Bool, token: String?) async throws -> CloudAppleChallenge
  func completeAppleSignIn(_ credential: CloudAppleCredential, token: String?) async throws -> String
  func deleteAccount(token: String) async throws
  func developmentLogin() async throws -> String
  func session(token: String) async throws -> CloudSessionUser?
  func machines(token: String) async throws -> [CloudMachine]
  func updateMachine(deviceId: String, name: String, icon: String?, token: String) async throws
  func removeMachine(deviceId: String, token: String) async throws
  func approveDevice(userCode: String, token: String) async throws
  func denyDevice(userCode: String, token: String) async throws
}

public final class CloudAccountClient: CloudAccountClienting, Sendable {
  private let baseURL: URL
  private let endpoints: CloudEndpointDirectory
  private let send: @Sendable (URLRequest) async throws -> (Data, URLResponse)

  public static func makeCookieFreeSession() -> URLSession {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    configuration.httpCookieStorage = nil
    return URLSession(configuration: configuration)
  }

  public init(
    baseURL: URL,
    urlSession: URLSession = CloudAccountClient.makeCookieFreeSession(),
    endpoints: CloudEndpointDirectory = .shared
  ) {
    self.baseURL = baseURL
    self.endpoints = endpoints
    self.send = { try await urlSession.data(for: $0) }
  }

  init(
    baseURL: URL,
    endpoints: CloudEndpointDirectory = .shared,
    send: @escaping @Sendable (URLRequest) async throws -> (Data, URLResponse)
  ) {
    self.baseURL = baseURL
    self.endpoints = endpoints
    self.send = send
  }

  public func discover() async throws -> CloudInstanceInfo {
    let (data, _) = try await perform(Self.discoveryPath)
    guard let info = try? JSONDecoder().decode(CloudInstanceInfo.self, from: data) else {
      throw CloudAccountClientError.notACloudInstance
    }
    endpoints.record(info.endpoints, for: baseURL)
    _ = endpoints.claimRefresh(for: baseURL)
    return info
  }

  public func verifyOneTimeToken(_ ott: String) async throws -> String {
    let body = try JSONEncoder().encode(["token": ott])
    let (data, response) = try await perform(
      "/api/auth/one-time-token/verify",
      method: "POST",
      body: body
    )
    return try Self.sessionToken(fromHeader: response, body: data)
  }

  public func developmentLogin() async throws -> String {
    let (data, response) = try await perform("/dev/login", method: "POST", body: Data())
    return try Self.sessionToken(fromHeader: response, body: data)
  }

  public func generateOneTimeToken(token: String) async throws -> String {
    let (data, _) = try await perform("/api/auth/one-time-token/generate", token: token)
    struct TokenBody: Decodable { let token: String }
    guard let body = try? JSONDecoder().decode(TokenBody.self, from: data), !body.token.isEmpty else {
      throw CloudAccountClientError.missingToken
    }
    return body.token
  }

  public func deleteAccount(token: String) async throws {
    _ = try await perform("/api/auth/delete-user", method: "POST", body: Data("{}".utf8), token: token)
  }

  static func sessionToken(
    fromHeader response: HTTPURLResponse, body data: Data
  ) throws
    -> String
  {
    if let header = response.value(forHTTPHeaderField: "set-auth-token"), !header.isEmpty {
      return header
    }
    struct TokenBody: Decodable {
      var token: String?
    }
    if let token = (try? JSONDecoder().decode(TokenBody.self, from: data))?.token, !token.isEmpty {
      return token
    }
    throw CloudAccountClientError.missingToken
  }

  public func session(token: String) async throws -> CloudSessionUser? {
    let (data, _) = try await perform("/api/auth/get-session", token: token)
    let trimmed = String(decoding: data, as: UTF8.self)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed != "null" else { return nil }
    struct SessionBody: Decodable {
      struct User: Decodable {
        var id: String
        var email: String?
        var name: String?
      }

      var user: User
    }
    guard let session = try? JSONDecoder().decode(SessionBody.self, from: data) else {
      return nil
    }
    return CloudSessionUser(
      userId: session.user.id,
      email: session.user.email,
      name: session.user.name
    )
  }

  public func machines(token: String) async throws -> [CloudMachine] {
    struct MachinesBody: Decodable {
      var machines: [CloudMachine]
    }
    let (data, _) = try await perform("/api/machines", token: token)
    do {
      return try JSONDecoder().decode(MachinesBody.self, from: data).machines
    } catch {
      throw CloudAccountClientError.invalidResponse
    }
  }

  public func updateMachine(deviceId: String, name: String, icon: String?, token: String) async throws {
    var fields = ["name": name]
    if let icon { fields["icon"] = icon }
    let body = try JSONEncoder().encode(fields)
    _ = try await perform(
      "/api/machines/\(escaped(deviceId))",
      method: "PATCH",
      body: body,
      token: token
    )
  }

  public func removeMachine(deviceId: String, token: String) async throws {
    _ = try await perform(
      "/api/machines/\(escaped(deviceId))",
      method: "DELETE",
      token: token
    )
  }

  private func escaped(_ pathComponent: String) -> String {
    pathComponent.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
      ?? pathComponent
  }

  private func url(for path: String, base: URL) throws -> URL {
    let trimmedBase =
      base.absoluteString.hasSuffix("/")
      ? String(base.absoluteString.dropLast())
      : base.absoluteString
    guard let url = URL(string: trimmedBase + path) else {
      throw CloudAccountClientError.invalidURL(trimmedBase + path)
    }
    return url
  }

  private static let discoveryPath = "/.well-known/codevisor"
  private static let advertisedAttemptTimeout: TimeInterval = 10

  private func sendFallingBack(
    _ request: URLRequest,
    base: URL,
    path: String
  ) async throws -> (Data, URLResponse) {
    var attempt = request
    if base != baseURL {
      attempt.timeoutInterval = min(request.timeoutInterval, Self.advertisedAttemptTimeout)
    }
    do {
      return try await send(attempt)
    } catch  where base != baseURL && CloudEndpointDirectory.isUnreachable(error) {
      endpoints.markUnreachable(base)
      var retry = request
      retry.url = try url(for: path, base: baseURL)
      return try await send(retry)
    }
  }

  @discardableResult
  func perform(
    _ path: String,
    method: String = "GET",
    body: Data? = nil,
    token: String? = nil
  ) async throws -> (Data, HTTPURLResponse) {
    if path != Self.discoveryPath, endpoints.claimRefresh(for: baseURL) {
      Task { [self] in _ = try? await discover() }
    }
    let base = path == Self.discoveryPath ? baseURL : endpoints.baseURL(.api, for: baseURL)
    var request = URLRequest(url: try url(for: path, base: base))
    request.httpMethod = method
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let token {
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    if let body {
      request.httpBody = body
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (data, response) = try await sendFallingBack(request, base: base, path: path)
    guard let httpResponse = response as? HTTPURLResponse else {
      throw CloudAccountClientError.invalidResponse
    }
    guard (200..<300).contains(httpResponse.statusCode) else {
      struct ErrorBody: Decodable { let code: String?; let message: String? }
      if path.hasPrefix("/api/auth/device"),
        let error = Self.deviceApprovalError(status: httpResponse.statusCode, body: data)
      {
        throw error
      }
      if path.hasPrefix("/api/auth/"),
        let error = Self.emailAuthError(
          code: (try? JSONDecoder().decode(ErrorBody.self, from: data))?.code, status: httpResponse.statusCode)
      {
        throw error
      }
      if (try? JSONDecoder().decode(ErrorBody.self, from: data))?.code == "SESSION_EXPIRED" {
        throw CloudAccountClientError.recentSignInRequired
      }
      if path.hasPrefix("/api/auth/apple/native/"),
        let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.message,
        !message.isEmpty, message.count <= 300
      {
        throw CloudAccountClientError.authenticationFailed(message)
      }
      throw CloudAccountClientError.httpStatus(httpResponse.statusCode)
    }
    return (data, httpResponse)
  }
}
