import Foundation

public struct CloudSandboxClient: SandboxClienting {
  public static let ownerDeviceId = "codevisor-cloud"

  public typealias Transport =
    @Sendable (_ method: String, _ path: String, _ body: Data?) async throws -> (
      Data, Int
    )

  private let transport: Transport

  public init(transport: @escaping Transport) {
    self.transport = transport
  }

  public func sandboxVendors() async throws -> ServerSandboxVendors {
    try await get("/api/sandbox-providers")
  }

  public func sandboxProviders() async throws -> [ServerSandboxProvider] {
    let response: Accounts = try await get("/api/sandbox-accounts")
    return response.accounts
  }

  public func createSandboxProvider(_ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider {
    try await send("/api/sandbox-accounts", method: "POST", body: request)
  }

  public func updateSandboxProvider(
    id: String, _ request: ServerSandboxProviderRequest
  ) async throws -> ServerSandboxProvider {
    try await send("/api/sandbox-accounts/\(component(id))", method: "PUT", body: request)
  }

  public func sandboxProviderMaximums(id: String) async throws -> [String: Double] {
    let response: Maximums = try await get("/api/sandbox-accounts/\(component(id))/maximums")
    return response.maximums
  }

  public func deleteSandboxProviderAndProfiles(id: String) async throws {
    _ = try await perform("DELETE", "/api/sandbox-accounts/\(component(id))?cascade=true", nil)
  }

  public func sandboxProfiles() async throws -> [ServerSandboxProfile] {
    let response: Profiles = try await get("/api/sandbox-profiles")
    return response.profiles
  }

  public func createSandboxProfile(_ request: ServerSandboxProfileRequest) async throws -> ServerSandboxProfile {
    try await send("/api/sandbox-profiles", method: "POST", body: request)
  }

  public func updateSandboxProfile(
    id: String, _ request: ServerSandboxProfileRequest
  ) async throws -> ServerSandboxProfile {
    try await send("/api/sandbox-profiles/\(component(id))", method: "PUT", body: request)
  }

  public func deleteSandboxProfile(id: String) async throws {
    _ = try await perform("DELETE", "/api/sandbox-profiles/\(component(id))", nil)
  }

  public func sandboxAvailability() async throws -> [ServerSandboxAvailability] {
    let response: Availability = try await get("/api/sandbox-profiles/availability")
    return response.profiles
  }

  public func sandboxes() async throws -> [ServerSandbox] {
    try await get("/api/sandboxes")
  }

  public func destroySandbox(id: String) async throws {
    _ = try await perform("DELETE", "/api/sandboxes/\(component(id))", nil)
  }

  public func wakeSandbox(id: String) async throws -> ServerSandbox {
    try await send("/api/sandboxes/\(component(id))/wake", method: "POST", body: Optional<Empty>.none)
  }

  public func createSandbox(_ request: ServerSandboxRequest) async throws -> ServerSandbox {
    try await send("/api/sandboxes", method: "POST", body: request)
  }

  public func claimSandboxWorkspace(id: String, workspaceId: UUID) async throws -> ServerSandbox {
    try await send(
      "/api/sandboxes/\(component(id))/workspace", method: "POST", body: ["workspaceId": workspaceId.uuidString])
  }

  public func chooseSandboxHarness(id: String, harnessId: String) async throws {
    _ = try await perform(
      "PUT", "/api/sandboxes/\(component(id))/harness", try JSONEncoder().encode(["harnessId": harnessId]))
  }

  public func sandboxConsent() async throws -> CloudSandboxConsent? {
    let consent: CloudSandboxConsent = try await get("/api/sandbox-consent")
    return consent
  }

  public func agreeToSandboxStatement(version: Int) async throws -> CloudSandboxConsent {
    try await send("/api/sandbox-consent", method: "PUT", body: ["statementVersion": version])
  }

  private func get<Response: Decodable>(_ path: String) async throws -> Response {
    try JSONDecoder().decode(Response.self, from: try await perform("GET", path, nil))
  }

  private func send<Response: Decodable, Body: Encodable>(
    _ path: String, method: String, body: Body?
  ) async throws -> Response {
    let encoded = try body.map { try JSONEncoder().encode($0) }
    return try JSONDecoder().decode(Response.self, from: try await perform(method, path, encoded))
  }

  private func perform(_ method: String, _ path: String, _ body: Data?) async throws -> Data {
    let (data, status) = try await transport(method, path, body)
    guard (200..<300).contains(status) else {
      throw CodevisorServerClientError.httpStatus(status, String(data: data, encoding: .utf8) ?? "")
    }
    return data
  }

  private func component(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value
  }

  private struct Empty: Encodable {}
  private struct Accounts: Decodable { var accounts: [ServerSandboxProvider] }
  private struct Maximums: Decodable { var maximums: [String: Double] }
  private struct Profiles: Decodable { var profiles: [ServerSandboxProfile] }
  private struct Availability: Decodable { var profiles: [ServerSandboxAvailability] }
}

public struct CloudSandboxConsent: Decodable, Equatable, Sendable {
  public static let consentNeededCode = "sandboxConsentNeeded"

  public var agreed: Bool
  public var statementVersion: Int

  public init(agreed: Bool, statementVersion: Int) {
    self.agreed = agreed
    self.statementVersion = statementVersion
  }

  public static func isNeeded(by error: any Error) -> Bool {
    struct Failure: Decodable { var code: String? }
    guard case CodevisorServerClientError.httpStatus(409, let body) = error,
      let data = body.data(using: .utf8),
      let failure = try? JSONDecoder().decode(Failure.self, from: data)
    else { return false }
    return failure.code == consentNeededCode
  }
}
