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

  public func sandboxEnvironment() async throws -> CloudSandboxEnvironment {
    try await get("/api/sandbox-environment")
  }

  public func saveSandboxAPIKey(_ key: String, for harness: CloudSandboxHarness) async throws -> CloudSandboxSignIn {
    var saved: CloudSandboxSignIn = try await send(
      "/api/sandbox-environment/sign-ins/\(harness.rawValue)", method: "PUT", body: ["apiKey": key])
    guard saved.harnessId == harness.rawValue else { throw CodevisorServerClientError.invalidResponse }
    saved.selected = true
    return saved
  }

  public func saveGitHubToken(_ token: String) async throws {
    guard !token.isEmpty, try await sandboxEnvironment().canSaveGitHubToken else {
      throw CodevisorServerClientError.invalidResponse
    }
    let body = ["signIns": [["host": "github.com", "token": token]]]
    _ = try await perform("PUT", "/api/sandbox-environment/git", JSONEncoder().encode(body))
  }

  public func addSandboxProject(name: String, repoUrl: String) async throws {
    guard !name.isEmpty, CloudSandboxEnvironment.acceptsHTTPS(repoUrl) else {
      throw CodevisorServerClientError.invalidResponse
    }
    let saved = try await accountProjects().filter { $0.machineId == Self.ownerDeviceId }
    var projects = saved.map { project in
      ["id": project.id, "name": project.name, "repoUrl": project.repoUrl].compactMapValues { $0 }
    }
    guard !saved.contains(where: { $0.repoUrl == repoUrl }) else { return }
    projects.append(["id": UUID().uuidString.lowercased(), "name": name, "repoUrl": repoUrl])
    let body = try JSONEncoder().encode(["projects": projects])
    _ = try await perform("PUT", "/api/sandbox-environment/projects", body)
  }

  public func saveSandboxPlugin(name: String, url: String, bearerToken: String) async throws {
    guard CloudSandboxEnvironment.acceptsHTTPS(url) else { throw CodevisorServerClientError.invalidResponse }
    var body = ["url": url]
    if !bearerToken.isEmpty { body["bearerToken"] = bearerToken }
    let _: CloudSandboxEnvironment.Plugin = try await send(pluginPath(name), method: "PUT", body: body)
  }

  public func bundledSandboxPlugins() async throws -> [CloudSandboxPlugin] {
    let catalog: CloudSandboxPlugin.Catalog = try await get("/v0/servers")
    return catalog.servers.compactMap(\.plugin)
  }

  public func pluginAccounts(for plugin: CloudSandboxPlugin) async throws -> [CloudSandboxPlugin.Account] {
    let response: PluginAccounts = try await get(pluginPath(plugin.name) + "/accounts")
    return response.accounts.filter { $0.plugin == plugin.id }
  }

  public func savePluginAccount(
    for plugin: CloudSandboxPlugin, replacing accountId: String?, label: String, values: [String: String],
    accessToken: String
  ) async throws {
    let path = try pluginPath(plugin.name)
    let _: CloudSandboxEnvironment.Plugin = try await send(path, method: "PUT", body: Install(catalogId: plugin.id))
    let accountPath = path + "/accounts" + (try accountId.map { "/" + (try pathSegment($0)) } ?? "")
    let body = PluginCredentials(
      catalogId: plugin.id, label: label.isEmpty ? nil : label, values: plugin.accounts.oauth == nil ? values : nil,
      accessToken: plugin.accounts.oauth == nil ? nil : accessToken)
    let _: CloudSandboxPlugin.Account = try await send(
      accountPath, method: accountId == nil ? "POST" : "PUT", body: body)
  }

  public func revokePluginAccount(_ account: CloudSandboxPlugin.Account, for plugin: CloudSandboxPlugin) async throws {
    guard account.plugin == plugin.id else { throw CodevisorServerClientError.invalidResponse }
    let path = try pluginPath(plugin.name) + "/accounts/" + pathSegment(account.id)
    _ = try await perform("DELETE", path, nil)
  }

  private func pluginPath(_ name: String) throws -> String {
    try "/api/sandbox-environment/plugins/" + pathSegment(name)
  }

  private func pathSegment(_ value: String) throws -> String {
    guard !value.isEmpty, value != ".", value != "..",
      let encoded = value.addingPercentEncoding(
        withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~")))
    else { throw CodevisorServerClientError.invalidResponse }
    return encoded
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
      if path.hasPrefix("/api/sandbox-environment/") {
        throw CodevisorServerClientError.httpStatus(status, "")
      }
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
  private struct Install: Encodable {
    let catalogId: String
    let enabled = true
  }
  private struct PluginAccounts: Decodable { let accounts: [CloudSandboxPlugin.Account] }
  private struct PluginCredentials: Encodable {
    let catalogId: String
    let label: String?
    let values: [String: String]?
    let accessToken: String?
  }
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
