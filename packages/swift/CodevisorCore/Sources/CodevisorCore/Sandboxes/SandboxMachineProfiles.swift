import CodevisorClient
import Foundation
import Observation

public struct SandboxMachineProfile: Equatable, Sendable {
  public let id: String
  public let name: String
  public let vendor: String

  public init(id: String, name: String, vendor: String) {
    self.id = id
    self.name = name
    self.vendor = vendor
  }
}

public struct SandboxOwner: Sendable {
  let deviceId: String
  let client: any SandboxClienting
}

public struct SandboxMachineProfilesLoadKey: Equatable, Sendable {
  let hasCloudClient: Bool
  let sandboxPresence: [String: Bool]
  let pendingArchiveMachines: Set<String>
  let ownerAvailabilities: [String: ServerAvailability?]
  let revision: Int
}

@MainActor
@Observable
public final class SandboxMachineProfiles {
  public static let recordsNamespace = "sandbox-records"

  private var profilesByOwner: [String: [String: SandboxMachineProfile]] = [:]
  private var powersByOwner: [String: [String: SandboxMachinePower]] = [:]
  private var recordsByOwner: [String: [String: Record]] = [:]
  private var restoringByOwner: [String: [UUID: RestoringWorkspace]] = [:]
  private var agentsInSetupByOwner: [String: [SandboxAgentInSetup]] = [:]

  public init() {}

  public func profile(forDevice deviceId: String, ownedBy ownerDeviceId: String) -> SandboxMachineProfile? {
    profilesByOwner[ownerDeviceId]?[deviceId]
  }

  public func power(forDevice deviceId: String, ownedBy ownerDeviceId: String) -> SandboxMachinePower? {
    powersByOwner[ownerDeviceId]?[deviceId]
  }

  var restoringWorkspaces: [UUID: RestoringWorkspace] {
    restoringByOwner.values.reduce(into: [:]) { all, owned in all.merge(owned) { current, _ in current } }
  }

  public func agentsInSetup(for parent: ChatSession, besides children: [ChatSession]) -> [SandboxAgentInSetup] {
    let startedOn = Set(children.map(\.serverId))
    return Dictionary(knownAgentsInSetup.map { ($0.id, $0) }, uniquingKeysWith: { known, _ in known }).values
      .filter { agent in agent.parentId == parent.id && agent.machineId.map(startedOn.contains) != true }
      .sorted { ($0.createdAt, $0.sandboxId) < ($1.createdAt, $1.sandboxId) }
  }

  private var knownAgentsInSetup: [SandboxAgentInSetup] {
    guard let cloud = agentsInSetupByOwner[CloudSandboxClient.ownerDeviceId] else {
      return Array(agentsInSetupByOwner.values.joined())
    }
    return cloud + agentsInSetupByOwner.values.joined().filter { !$0.isCloudSandbox }
  }

  struct Record: Equatable, Sendable {
    let id: String
    let ready: Bool
    let usesRunner: Bool
    let accountId: String?
    let accountName: String?
  }

  func record(forDevice deviceId: String, ownedBy ownerDeviceId: String) -> Record? {
    recordsByOwner[ownerDeviceId]?[deviceId]
  }

  func setPower(
    _ power: SandboxPower?, device deviceId: String, ownedBy ownerDeviceId: String, wakeFailure: String? = nil
  ) {
    guard let current = self.power(forDevice: deviceId, ownedBy: ownerDeviceId) else { return }
    powersByOwner[ownerDeviceId]?[deviceId] = power.map {
      SandboxMachinePower(sandboxId: current.sandboxId, power: $0, wakeFailure: wakeFailure)
    }
  }

  @discardableResult
  func load(from owners: [SandboxOwner]) async -> [ServerSandbox] {
    await withTaskGroup(of: (String, OwnerSandboxes?).self) { group in
      var sandboxes: [ServerSandbox] = []
      for owner in owners {
        group.addTask { (owner.deviceId, await Self.sandboxes(on: owner.client)) }
      }
      for await (ownerDeviceId, loaded) in group {
        guard let loaded else { continue }
        store(loaded, for: ownerDeviceId)
        sandboxes.append(contentsOf: loaded.sandboxes)
      }
      return sandboxes
    }
  }

  private func store(_ loaded: OwnerSandboxes, for ownerDeviceId: String) {
    if let profiles = loaded.profiles, profilesByOwner[ownerDeviceId] != profiles {
      profilesByOwner[ownerDeviceId] = profiles
    }
    if powersByOwner[ownerDeviceId] != loaded.powers { powersByOwner[ownerDeviceId] = loaded.powers }
    if recordsByOwner[ownerDeviceId] != loaded.records { recordsByOwner[ownerDeviceId] = loaded.records }
    if restoringByOwner[ownerDeviceId] != loaded.restoring { restoringByOwner[ownerDeviceId] = loaded.restoring }
    if agentsInSetupByOwner[ownerDeviceId] != loaded.agentsInSetup {
      agentsInSetupByOwner[ownerDeviceId] = loaded.agentsInSetup
    }
  }

  private nonisolated static func sandboxes(on client: any SandboxClienting) async -> OwnerSandboxes? {
    async let sandboxes = try? client.sandboxes()
    async let profiles = try? client.sandboxProfiles()
    guard let sandboxes = await sandboxes else { return nil }
    let catalog = await profiles
    return OwnerSandboxes(
      sandboxes: sandboxes,
      profiles: catalog.map { matching(sandboxes, to: $0) }, powers: SandboxMachinePower.byDevice(sandboxes),
      records: await records(sandboxes, on: client), restoring: RestoringWorkspace.byWorkspace(sandboxes),
      agentsInSetup: sandboxes.compactMap(SandboxAgentInSetup.init))
  }

  private nonisolated static func records(
    _ sandboxes: [ServerSandbox], on client: any SandboxClienting
  ) async -> [String: Record] {
    let byVendor = Dictionary(grouping: sandboxes, by: \.vendor)
    let multipleAccounts = byVendor.values.contains { Set($0.compactMap(\.accountId)).count > 1 }
    let providers = multipleAccounts ? try? await client.sandboxProviders() : nil
    var records: [String: Record] = [:]
    for sandbox in sandboxes {
      guard let deviceId = sandbox.deviceId else { continue }
      let provider = providers?.first { $0.id == sandbox.accountId }
      records[deviceId] = Record(
        id: sandbox.id, ready: sandbox.resolvedState == .ready, usesRunner: sandbox.runner != nil,
        accountId: sandbox.accountId,
        accountName: provider?.identity ?? provider?.label)
    }
    return records
  }

  private nonisolated static func matching(
    _ sandboxes: [ServerSandbox], to profiles: [ServerSandboxProfile]
  ) -> [String: SandboxMachineProfile] {
    let profilesById = Dictionary(profiles.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var matched: [String: SandboxMachineProfile] = [:]
    for sandbox in sandboxes {
      guard let deviceId = sandbox.deviceId, let profile = sandbox.profileId.flatMap({ profilesById[$0] }) else {
        continue
      }
      matched[deviceId] = SandboxMachineProfile(id: profile.id, name: profile.name, vendor: profile.vendor)
    }
    return matched
  }
}

private struct OwnerSandboxes: Sendable {
  let sandboxes: [ServerSandbox]
  let profiles: [String: SandboxMachineProfile]?
  let powers: [String: SandboxMachinePower]
  let records: [String: SandboxMachineProfiles.Record]
  let restoring: [UUID: RestoringWorkspace]
  let agentsInSetup: [SandboxAgentInSetup]
}
