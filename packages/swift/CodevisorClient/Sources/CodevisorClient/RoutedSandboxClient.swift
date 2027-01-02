import Foundation

public struct RoutedSandboxClient: SandboxClienting {
  public static let cloudHostedVendors: Set<String> = ["daytona", "e2b", "instabox", "runpod", "vercel", "modal"]

  private let cloud: (any SandboxClienting)?
  private let machine: (any SandboxClienting)?

  public init(cloud: (any SandboxClienting)?, machine: (any SandboxClienting)?) {
    self.cloud = cloud
    self.machine = machine
  }

  public func sandboxVendors() async throws -> ServerSandboxVendors {
    async let there = optional { try await cloud?.sandboxVendors() }
    async let here = optional { try await machine?.sandboxVendors() }
    let (cloudVendors, machineVendors) = await (there, here)
    guard cloudVendors != nil || machineVendors != nil else {
      return try await failing { try await $0.sandboxVendors() }
    }
    let local = machineVendors?.vendors.filter { !Self.cloudHostedVendors.contains($0.id) } ?? []
    let hosted =
      cloudVendors?.vendors ?? machineVendors?.vendors.filter { Self.cloudHostedVendors.contains($0.id) } ?? []
    return ServerSandboxVendors(
      vendors: local + hosted,
      capabilities: machineVendors?.capabilities ?? [],
      maximums: machineVendors?.maximums ?? [:])
  }

  public func sandboxProviders() async throws -> [ServerSandboxProvider] {
    try await merged({ try await $0.sandboxProviders() })
  }

  public func createSandboxProvider(_ request: ServerSandboxProviderRequest) async throws -> ServerSandboxProvider {
    try await route(cloudHosted: Self.cloudHostedVendors.contains(request.vendor)).createSandboxProvider(request)
  }

  public func updateSandboxProvider(
    id: String, _ request: ServerSandboxProviderRequest
  ) async throws -> ServerSandboxProvider {
    try await route(cloudHosted: Self.cloudHostedVendors.contains(request.vendor)).updateSandboxProvider(
      id: id, request)
  }

  public func sandboxProfileOptions(id: String) async throws -> SandboxProfileOptions {
    try await route(cloudHosted: try await providerInCloud(id)).sandboxProfileOptions(id: id)
  }

  public func deleteSandboxProviderAndProfiles(id: String) async throws {
    try await route(cloudHosted: try await providerInCloud(id)).deleteSandboxProviderAndProfiles(id: id)
  }

  public func sandboxProfiles() async throws -> [ServerSandboxProfile] {
    try await merged({ try await $0.sandboxProfiles() })
  }

  public func createSandboxProfile(_ request: ServerSandboxProfileRequest) async throws -> ServerSandboxProfile {
    try await route(cloudHosted: Self.cloudHostedVendors.contains(request.vendor)).createSandboxProfile(request)
  }

  public func updateSandboxProfile(
    id: String, _ request: ServerSandboxProfileRequest
  ) async throws -> ServerSandboxProfile {
    try await route(cloudHosted: Self.cloudHostedVendors.contains(request.vendor)).updateSandboxProfile(
      id: id, request)
  }

  public func deleteSandboxProfile(id: String) async throws {
    try await route(cloudHosted: try await profileInCloud(id)).deleteSandboxProfile(id: id)
  }

  public func sandboxAvailability() async throws -> [ServerSandboxAvailability] {
    async let there = optional { try await cloud?.sandboxAvailability() }
    async let here = optional { try await machine?.sandboxAvailability() }
    let (cloudProfiles, machineProfiles) = await (there, here)
    var seen = Set<String>()
    return ((cloudProfiles ?? []) + (machineProfiles ?? [])).filter { seen.insert($0.profileId).inserted }
  }

  public func sandboxes() async throws -> [ServerSandbox] {
    try await merged({ try await $0.sandboxes() })
  }

  public func destroySandbox(id: String, discardingChats: Bool) async throws {
    try await route(cloudHosted: try await sandboxInCloud(id)).destroySandbox(id: id, discardingChats: discardingChats)
  }

  public func wakeSandbox(id: String) async throws -> ServerSandbox {
    try await route(cloudHosted: try await sandboxInCloud(id)).wakeSandbox(id: id)
  }

  public func createSandbox(_ request: ServerSandboxRequest) async throws -> ServerSandbox {
    try await route(cloudHosted: try await profileInCloud(request.profileId)).createSandbox(request)
  }

  public func claimSandboxWorkspace(id: String, workspaceId: UUID) async throws -> ServerSandbox {
    try await route(cloudHosted: try await sandboxInCloud(id)).claimSandboxWorkspace(id: id, workspaceId: workspaceId)
  }

  public func chooseSandboxHarness(id: String, harnessId: String) async throws {
    try await route(cloudHosted: try await sandboxInCloud(id)).chooseSandboxHarness(id: id, harnessId: harnessId)
  }

  public func sandboxConsent() async throws -> CloudSandboxConsent? {
    try await cloud?.sandboxConsent()
  }

  public func agreeToSandboxStatement(version: Int) async throws -> CloudSandboxConsent {
    guard let cloud else { throw CodevisorServerClientError.invalidResponse }
    return try await cloud.agreeToSandboxStatement(version: version)
  }

  private func route(cloudHosted: Bool) throws -> any SandboxClienting {
    if cloudHosted, let cloud { return cloud }
    if let machine { return machine }
    if let cloud { return cloud }
    throw CodevisorServerClientError.invalidResponse
  }

  private func providerInCloud(_ id: String) async throws -> Bool {
    guard let cloud else { return false }
    return try await cloud.sandboxProviders().contains { $0.id == id }
  }

  private func profileInCloud(_ id: String) async throws -> Bool {
    guard let cloud else { return false }
    return try await cloud.sandboxProfiles().contains { $0.id == id }
  }

  private func sandboxInCloud(_ id: String) async throws -> Bool {
    guard let cloud else { return false }
    return try await cloud.sandboxes().contains { $0.id == id }
  }

  private func merged<Item: Identifiable & Sendable>(
    _ list: @Sendable (any SandboxClienting) async throws -> [Item]
  ) async throws -> [Item] where Item.ID == String {
    async let there = optional { if let cloud { try await list(cloud) } else { nil } }
    async let here = optional { if let machine { try await list(machine) } else { nil } }
    let (cloudItems, machineItems) = await (there, here)
    guard cloudItems != nil || machineItems != nil else { return try await failing(list) }
    var seen = Set<String>()
    return ((cloudItems ?? []) + (machineItems ?? [])).filter { seen.insert($0.id).inserted }
  }

  private func failing<Value>(_ work: (any SandboxClienting) async throws -> Value) async throws -> Value {
    try await work(try route(cloudHosted: true))
  }
}

private func optional<Value: Sendable>(_ work: @Sendable () async throws -> Value?) async -> Value? {
  try? await work()
}
