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

  public func sandboxProfileOptions(id: String) async throws -> SandboxProfileOptions {
    try await get("/api/sandbox-accounts/\(component(id))/maximums")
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

  public func requestArchiveCheck(id: String, deviceId: String, workspaceId: UUID) async throws {
    let body = ["deviceId": deviceId, "workspaceId": workspaceId.uuidString.lowercased()]
    _ = try await perform("POST", "/api/sandboxes/\(component(id))/archive-check", JSONEncoder().encode(body))
  }

  public func destroySandbox(id: String) async throws {
    _ = try await perform("DELETE", "/api/sandboxes/\(component(id))", nil)
  }

  public func runnerUpdateInfo(
    id: String, deviceId: String, channel: ServerUpdateChannel
  ) async throws -> ServerUpdateInfo {
    try await send(
      "/api/sandboxes/\(component(id))/update", method: "POST",
      body: ["deviceId": deviceId, "channel": channel.rawValue])
  }

  public func applyRunnerUpdate(
    id: String, deviceId: String, channel: ServerUpdateChannel
  ) async throws -> ServerUpdateApplied {
    try await send(
      "/api/sandboxes/\(component(id))/update/apply", method: "POST",
      body: ["deviceId": deviceId, "channel": channel.rawValue])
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

  public func registerSandboxDevice(_ device: CloudSandboxDevice) async throws {
    _ = try await perform(
      "PUT", "/api/sandbox-devices/\(component(device.deviceId))",
      try JSONEncoder().encode(DeviceBody(publicKey: device.publicKey, name: device.name)))
  }

  public func sandboxDevices() async throws -> [CloudSandboxDevice] {
    let response: Devices = try await get("/api/sandbox-devices")
    return response.devices
  }

  public func sandboxArchive(id: String) async throws -> String {
    let response: Archive = try await get("/api/sandbox-archives/\(component(id))")
    return response.sealed
  }

  public func addSandboxArchiveRecipients(id: String, recipients: Data) async throws {
    _ = try await perform("POST", "/api/sandbox-archives/\(component(id))/recipients", recipients)
  }

  public func restoreSandbox(_ archived: ServerSandbox) async throws -> ServerSandbox {
    guard let profileId = archived.profileId, let projectId = archived.projectId else {
      throw CodevisorServerClientError.httpStatus(409, "This sandbox has no profile to restore onto")
    }
    return try await send(
      "/api/sandboxes", method: "POST",
      body: ["profileId": profileId, "projectId": projectId, "restoreFrom": archived.id])
  }

  public func accountProjects() async throws -> [CloudAccountProject] {
    let response: Projects = try await get("/api/sandbox-projects")
    return response.projects
  }

  public func sandbox(id: String) async throws -> ServerSandbox {
    try await get("/api/sandboxes/\(component(id))")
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
  private struct DeviceBody: Encodable {
    var publicKey: String
    var name: String?
  }
  private struct Devices: Decodable { var devices: [CloudSandboxDevice] }
  private struct Archive: Decodable { var sealed: String }
  private struct Accounts: Decodable { var accounts: [ServerSandboxProvider] }
  private struct Profiles: Decodable { var profiles: [ServerSandboxProfile] }
  private struct Availability: Decodable { var profiles: [ServerSandboxAvailability] }
  private struct Projects: Decodable { var projects: [CloudAccountProject] }
}

public struct CloudAccountProject: Decodable, Equatable, Sendable {
  public var id: String
  public var name: String
  public var repoUrl: String?
  public var repoKey: String?
  public var machineId: String

  public init(id: String, name: String, repoUrl: String? = nil, repoKey: String? = nil, machineId: String) {
    self.id = id
    self.name = name
    self.repoUrl = repoUrl
    self.repoKey = repoKey
    self.machineId = machineId
  }

  public var serverProject: ServerProject {
    ServerProject(
      id: id, name: name, origin: .codevisor, createdAt: "1970-01-01T00:00:00.000Z", locations: [],
      repoUrl: repoUrl, repoKey: repoKey)
  }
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

public struct CloudSandboxDevice: Codable, Equatable, Sendable {
  public var deviceId: String
  public var publicKey: String
  public var name: String?

  public init(deviceId: String, publicKey: String, name: String? = nil) {
    self.deviceId = deviceId
    self.publicKey = publicKey
    self.name = name
  }
}
