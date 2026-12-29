import CodevisorClient
import Foundation
import Observation

public enum SandboxProviderSave: Equatable, Sendable {
  case saved(ServerSandboxProvider)
  case choose(ServerSandboxField)
  case failed
}

@MainActor
@Observable
public final class SandboxSettingsModel {
  public static let syncNamespaces = ["sandbox-accounts", "sandbox-profiles"]
  public static let statement = "Sandboxes run from Codevisor Cloud, which keeps your keys and sign-ins."

  public private(set) var vendors = ServerSandboxVendors()
  @ObservationIgnored var onCatalogChanged: (() -> Void)?
  public private(set) var providers: [ServerSandboxProvider] = [] {
    didSet { if providers != oldValue { onCatalogChanged?() } }
  }
  public private(set) var profiles: [ServerSandboxProfile] = [] {
    didSet { if profiles != oldValue { onCatalogChanged?() } }
  }
  public private(set) var backupFailures: [ServerSandbox] = []
  public private(set) var hosts: [SandboxHost] = []
  public private(set) var hasLoaded = false
  public private(set) var consent: CloudSandboxConsent?
  public private(set) var refusedFieldKey: String?
  public var errorMessage: String? {
    didSet {
      if errorMessage == nil { refusedFieldKey = nil }
    }
  }
  private var profileOptions: [String: SandboxProfileOptions] = [:]

  public init() {}

  func reset() {
    consent = nil
    providers = []
    profiles = []
    vendors = ServerSandboxVendors()
    hosts = []
    backupFailures = []
    profileOptions = [:]
    hasLoaded = false
    errorMessage = nil
  }

  public func load(from client: any SandboxClienting, machines: [SandboxMachine]) async {
    async let sandboxes = try? client.sandboxes()
    async let vendors = try? client.sandboxVendors()
    async let providers = try? client.sandboxProviders()
    async let profiles = try? client.sandboxProfiles()
    async let consent = try? client.sandboxConsent()
    let loaded = await (vendors, providers, profiles, consent, sandboxes)
    guard !Task.isCancelled else { return }
    self.vendors = loaded.0 ?? self.vendors
    self.providers = loaded.1 ?? self.providers
    self.profiles = loaded.2 ?? self.profiles
    self.consent = loaded.3 ?? self.consent
    if let listed = loaded.4 { backupFailures = listed.filter { $0.backupError != nil } }
    hasLoaded = true
    await loadHosts(on: machines)
  }

  public func vendor(_ id: String) -> ServerSandboxVendor? { vendors.vendor(id) }

  public static func usesCloudSandboxes(in configSync: ConfigSync) -> Bool {
    (syncNamespaces + [SandboxMachineProfiles.recordsNamespace]).contains { namespace in
      _ = configSync.revisionsByNamespace[namespace]
      return configSync.entries(namespace: namespace).contains { entry in
        entry.deleted != true
          && RoutedSandboxClient.cloudHostedVendors.contains(entry.value["provider"]?.stringValue ?? "")
      }
    }
  }

  public var needsEnabling: Bool { consent?.agreed == false }

  public func enablementBadge(_ configSync: ConfigSync) -> Int {
    needsEnabling && Self.usesCloudSandboxes(in: configSync) ? 1 : 0
  }

  public func loadConsent(from client: any SandboxClienting) async {
    guard let consent = try? await client.sandboxConsent() else { return }
    self.consent = consent
  }

  public func enable(using client: any SandboxClienting) async {
    _ = await attempt {
      consent = try await client.agreeToSandboxStatement(version: consent?.statementVersion ?? 1)
    }
  }

  public func profile(_ id: String) -> ServerSandboxProfile? {
    profiles.first { $0.id == id }
  }

  public func provider(_ id: String?) -> ServerSandboxProvider? {
    id.flatMap { id in providers.first { $0.id == id } }
  }

  public func profiles(of provider: ServerSandboxProvider) -> [ServerSandboxProfile] {
    profiles.filter { $0.providerId == provider.id }
  }

  public var profilesWithoutProvider: [ServerSandboxProfile] {
    profiles.filter { provider($0.providerId) == nil }
  }

  public var hasNothingSetUp: Bool {
    hasLoaded && providers.isEmpty && profiles.isEmpty
  }

  public func hosts(for capability: String?) -> [SandboxHost] {
    guard let capability else { return hosts }
    return hosts.filter { $0.capabilities.contains(capability) }
  }

  public func loadProfileOptions(of providerId: String?, from client: any SandboxClienting) async {
    guard let providerId, let options = try? await client.sandboxProfileOptions(id: providerId) else { return }

    profileOptions[providerId] = options
  }

  public func steps(for field: ServerSandboxField, in draft: SandboxProfileDraft) -> SandboxFieldSteps? {
    guard field.steps != nil else { return nil }

    let saved = savedValue(of: field, in: draft)?.numberValue
    return SandboxFieldSteps(field: field, maximum: maximum(of: field, providerId: draft.providerId), keeping: saved)
  }

  public func offered(_ field: ServerSandboxField, in draft: SandboxProfileDraft) -> ServerSandboxField {
    let saved = savedValue(of: field, in: draft)?.stringValue
    var offered = field
    if let id = draft.providerId, var choices = profileOptions[id]?.choices?[field.key], !choices.isEmpty {
      if let value = draft.fields.text[field.key], !value.isEmpty, !choices.contains(where: { $0.value == value }) {
        choices.append(.init(value: value, label: value))
      }
      offered.type = .choice
      offered.choices = choices
    }
    return offered.limited(to: maximum(of: field, providerId: draft.providerId), keeping: saved)
  }

  public func gpuHourlyRate(in draft: SandboxProfileDraft) -> Double? {
    guard draft.vendor?.id == "runpod", let id = draft.providerId,
      let gpu = draft.fields.text["gpu"], let count = Int(draft.fields.text["gpuCount"] ?? ""), count > 0,
      let rate = profileOptions[id]?.choices?["gpu"]?.first(where: { $0.value == gpu })?.hourlyRateUSD
    else { return nil }
    return rate * Double(count)
  }

  public func error(on key: String) -> String? {
    refusedFieldKey == key ? errorMessage : nil
  }

  public func error(outside keys: [String]) -> String? {
    guard let refusedFieldKey, keys.contains(refusedFieldKey) else { return errorMessage }
    return nil
  }

  public func title(of provider: ServerSandboxProvider) -> String {
    let title = plainTitle(of: provider)
    guard let label = provider.label, sharesTitle(title, with: provider), !title.hasSuffix(label) else { return title }

    return "\(title) (\(label))"
  }

  private func sharesTitle(_ title: String, with provider: ServerSandboxProvider) -> Bool {
    providers.contains { $0.id != provider.id && plainTitle(of: $0) == title }
  }

  private func plainTitle(of provider: ServerSandboxProvider) -> String {
    let vendor = vendor(provider.vendor)
    let vendorName = vendor?.displayName ?? provider.vendor
    guard let machineId = provider.machineId(for: vendor) else { return provider.title(vendorName: vendorName) }
    return "\(vendorName) · \(hostName(machineId))"
  }

  public func save(
    _ draft: SandboxProviderDraft, using client: any SandboxClienting
  ) async
    -> SandboxProviderSave
  {
    guard let request = draft.request else { return .failed }

    do {
      let provider =
        if let id = draft.providerId {
          try await client.updateSandboxProvider(id: id, request)
        } else {
          try await client.createSandboxProvider(request)
        }
      providers = Self.replacing(provider, in: providers)
      errorMessage = nil
      return .saved(provider)
    } catch {
      report(error)
      return ServerSandboxField.offered(in: error).map(SandboxProviderSave.choose) ?? .failed
    }
  }

  public func save(_ draft: SandboxProfileDraft, using client: any SandboxClienting) async -> Bool {
    guard let request = draft.request else { return false }

    return await attempt {
      let saved =
        if let id = draft.profileId {
          try await client.updateSandboxProfile(id: id, request)
        } else {
          try await client.createSandboxProfile(request)
        }
      profiles = Self.replacing(saved, in: profiles)
    }
  }

  public func delete(_ profile: ServerSandboxProfile, using client: any SandboxClienting) async {
    _ = await attempt {
      try await client.deleteSandboxProfile(id: profile.id)
      profiles.removeAll { $0.id == profile.id }
    }
  }

  public func removal(
    of provider: ServerSandboxProvider, on machines: [SandboxMachine], offline: [String],
    cloud: (any SandboxClienting)? = nil
  ) async -> SandboxProviderRemoval {
    let sandboxes =
      if let cloud, Self.isCloudHosted(provider) {
        (try? await cloud.sandboxes()) ?? []
      } else {
        await Self.sandboxes(on: machines)
      }
    return SandboxProviderRemoval(
      providerTitle: title(of: provider),
      profileCount: profiles(of: provider).count,
      workspaceCount: sandboxes.filter { Self.holdsWorkspace($0, on: provider) }.count,
      offlineMachineNames: offline)
  }

  public func delete(
    _ provider: ServerSandboxProvider, on machines: [SandboxMachine], cloud: (any SandboxClienting)? = nil
  ) async -> Bool {
    await attempt {
      if let cloud, Self.isCloudHosted(provider) {
        try await cloud.deleteSandboxProviderAndProfiles(id: provider.id)
        consent = try? await cloud.sandboxConsent()
      } else {
        for machine in machines {
          try await Self.deleteWithProfiles(provider, on: machine)
        }
      }
      profiles.removeAll { $0.providerId == provider.id }
      providers.removeAll { $0.id == provider.id }
    }
  }

  private static func isCloudHosted(_ provider: ServerSandboxProvider) -> Bool {
    RoutedSandboxClient.cloudHostedVendors.contains(provider.vendor)
  }

  private static func deleteWithProfiles(_ provider: ServerSandboxProvider, on machine: SandboxMachine) async throws {
    do {
      try await machine.client.deleteSandboxProviderAndProfiles(id: provider.id)
    } catch CodevisorServerClientError.httpStatus(501, _) {
      return
    }
  }

  private static func sandboxes(on machines: [SandboxMachine]) async -> [ServerSandbox] {
    await withTaskGroup(of: [ServerSandbox].self) { group in
      for machine in machines {
        group.addTask { (try? await machine.client.sandboxes()) ?? [] }
      }
      var byId: [String: ServerSandbox] = [:]
      for await listed in group {
        for sandbox in listed { byId[sandbox.id] = sandbox }
      }
      return Array(byId.values)
    }
  }

  private static func holdsWorkspace(_ sandbox: ServerSandbox, on provider: ServerSandboxProvider) -> Bool {
    sandbox.accountId == provider.id && sandbox.workspaceId != nil
      && ![.archived, .failed].contains(sandbox.resolvedState)
  }

  private func hostName(_ serverId: String) -> String {
    hosts.first { $0.serverId == serverId }?.name ?? "another Mac"
  }

  private func savedValue(of field: ServerSandboxField, in draft: SandboxProfileDraft) -> SandboxFieldValue? {
    profile(draft.profileId ?? "")?.values[field.key]
  }

  private func maximum(of field: ServerSandboxField, providerId: String?) -> Double? {
    profileOptions[providerId ?? ""]?.maximums[field.key] ?? hostMaximum(of: field, providerId: providerId)
  }

  private func report(_ error: any Error) {
    errorMessage = ErrorReporter.userFacingMessage(for: error)
    refusedFieldKey = ServerSandboxField.refusedKey(in: error)
  }

  private func hostMaximum(of field: ServerSandboxField, providerId: String?) -> Double? {
    guard let provider = provider(providerId),
      let machineId = provider.machineId(for: vendor(provider.vendor))
    else { return nil }
    return hosts.first { $0.serverId == machineId }?.maximums[provider.vendor]?[field.key]
  }

  private func attempt(_ work: () async throws -> Void) async -> Bool {
    do {
      try await work()
      errorMessage = nil
      return true
    } catch {
      report(error)
      return false
    }
  }

  private static func replacing<Item: Identifiable>(_ item: Item, in items: [Item]) -> [Item] {
    guard let index = items.firstIndex(where: { $0.id == item.id }) else { return items + [item] }
    var updated = items
    updated[index] = item
    return updated
  }

  private func loadHosts(on machines: [SandboxMachine]) async {
    var found: [Int: SandboxHost] = [:]
    await withTaskGroup(of: (Int, SandboxHost?).self) { group in
      for (index, machine) in machines.enumerated() {
        group.addTask { (index, await Self.host(machine)) }
      }
      for await (index, host) in group {
        guard let host else { continue }
        found[index] = host
        hosts = hosts.filter { $0.serverId != host.serverId } + [host]
      }
    }
    guard !Task.isCancelled else { return }
    hosts = found.sorted { $0.key < $1.key }.map(\.value)
  }

  private static func host(_ machine: SandboxMachine) async -> SandboxHost? {
    async let info = try? machine.client.info()
    async let vendors = try? machine.client.sandboxVendors()
    guard let info = await info, let vendors = await vendors, !vendors.capabilities.isEmpty else { return nil }
    return SandboxHost(
      serverId: info.id, name: machine.name, capabilities: Set(vendors.capabilities), maximums: vendors.maximums)
  }
}
