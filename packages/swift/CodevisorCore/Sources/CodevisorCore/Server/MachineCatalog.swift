import Foundation

@MainActor
final class MachineCatalog {
  var cloudProvider: (any CloudMachineProviding)?

  private let includesLocalMachine: Bool
  private let connections: MachineConnections

  init(includesLocalMachine: Bool, connections: MachineConnections) {
    self.includesLocalMachine = includesLocalMachine
    self.connections = connections
  }

  var machines: [CodevisorMachine] {
    guard includesLocalMachine else { return [] }
    var local = CodevisorMachine.local
    let presence = localCloudMachine
    if let presence { local.name = presence.name }
    local.icon = icon(chosen: presence?.icon, reportedBy: local.id)
    return [local]
  }

  var allMachines: [CodevisorMachine] {
    let cloud = cloudOnlyMachines
    let computers = machines + cloud.filter { $0.ephemeral == nil }.map(listed)
    let names = Dictionary(
      MachineNames.toldApart(computers).map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
    return (machines + cloud.map(listed)).map { machine in
      var machine = machine
      machine.name = names[machine.id] ?? machine.name
      return machine
    }
  }

  private func listed(_ cloud: CloudMachine) -> CodevisorMachine {
    var machine = CodevisorMachine.cloud(from: cloud)
    machine.icon = icon(chosen: cloud.icon, reportedBy: machine.id)
    if let loopback = cloudProvider?.loopbackBaseURL(for: cloud) {
      machine.baseURL = loopback
    }
    return machine
  }

  var accountMachineCount: Int? {
    let thisMac = includesLocalMachine ? 1 : 0
    guard let cloudProvider else { return thisMac }
    guard cloudProvider.hasCompletedCloudBootstrap, !cloudProvider.isCloudSigningIn else { return nil }
    guard cloudProvider.isCloudSignedIn else { return thisMac }
    guard cloudProvider.isCloudRosterVerified || !cloudProvider.cloudMachines.isEmpty else { return nil }

    let ownDeviceId = connections.statusById[CodevisorMachine.local.id]?.cloudDeviceId
    guard !includesLocalMachine || ownDeviceId != nil else { return nil }

    let computers = cloudProvider.cloudMachines.filter { $0.ephemeral == nil && !isLeftover($0) }
    let deviceIds = Set(computers.map(\.deviceId))
    return thisMac + deviceIds.count { $0 != ownDeviceId }
  }

  var cloudOnlyMachines: [CloudMachine] {
    guard let cloudProvider, cloudProvider.isCloudSignedIn else { return [] }
    let knownCloudIds = configuredCloudIds
    return cloudProvider.cloudMachines.filter {
      !knownCloudIds.contains($0.deviceId) && !mayBeThisMac($0) && !isLeftover($0)
    }
  }

  private var configuredCloudIds: Set<String> {
    let configuredIds = Set(machines.map(\.id))
    return Set(
      connections.statusById
        .filter { configuredIds.contains($0.key) }
        .values
        .compactMap(\.cloudDeviceId)
    )
  }

  private func mayBeThisMac(_ machine: CloudMachine) -> Bool {
    includesLocalMachine && !localDeviceIdIsKnown && machine.name == CodevisorMachine.local.name
  }

  private func isLeftover(_ machine: CloudMachine) -> Bool {
    guard !machine.online, let serverId = machine.stableServerId, let cloudProvider else { return false }

    return cloudProvider.cloudMachines.contains { other in
      other.deviceId != machine.deviceId && other.stableServerId == serverId && replaces(other, machine)
    }
  }

  private func replaces(_ newer: CloudMachine, _ older: CloudMachine) -> Bool {
    newer.online || newer.deviceId == localCloudMachine?.deviceId || newer.lastSeenAt > older.lastSeenAt
  }

  private var localDeviceIdIsKnown: Bool {
    connections.statusById[CodevisorMachine.local.id]?.cloudDeviceId != nil
  }

  var localCloudMachine: CloudMachine? {
    guard let deviceId = connections.statusById[CodevisorMachine.local.id]?.cloudDeviceId,
      let cloudProvider, cloudProvider.isCloudSignedIn
    else { return nil }
    return cloudProvider.cloudMachines.first { $0.deviceId == deviceId }
  }

  func machine(for id: String) -> CodevisorMachine? {
    allMachines.first { $0.id == id }
  }

  func cloudMachine(forMachineId id: String) -> CloudMachine? {
    guard let deviceId = CodevisorMachine.cloudDeviceId(forMachineId: id),
      let cloudProvider, cloudProvider.isCloudSignedIn
    else { return nil }
    return cloudProvider.cloudMachines.first { $0.deviceId == deviceId }
  }

  func name(of cloud: CloudMachine) -> String {
    machine(for: CodevisorMachine.cloudIdPrefix + cloud.deviceId)?.name ?? cloud.name
  }

  func icon(for cloud: CloudMachine) -> MachineIcon {
    let machineId =
      cloud.deviceId == localCloudMachine?.deviceId
      ? CodevisorMachine.local.id : CodevisorMachine.cloudIdPrefix + cloud.deviceId
    return icon(chosen: cloud.icon, reportedBy: machineId)
  }

  func isCloudTwinOfConfiguredMachine(_ machineId: String) -> Bool {
    guard let deviceId = CodevisorMachine.cloudDeviceId(forMachineId: machineId) else {
      return false
    }
    let configuredIds = Set(machines.map(\.id))
    return connections.statusById.contains { key, status in
      configuredIds.contains(key) && status.cloudDeviceId == deviceId
    }
  }

  func canonicalComposerMachineId(for id: String) -> String? {
    if machine(for: id) != nil, !isCloudTwinOfConfiguredMachine(id) {
      return id
    }
    guard let deviceId = CodevisorMachine.cloudDeviceId(forMachineId: id) else {
      return nil
    }
    return machines.first {
      connections.statusById[$0.id]?.cloudDeviceId == deviceId
    }?.id
  }

  func fleetMachineName(for serverId: String) -> String? {
    machine(for: serverId)?.name
  }

  func machineId(forSyncKey key: String) -> String? {
    connections.statusById.first { $0.value.serverId == key }?.key
  }

  func syncKey(forMachineId id: String) -> String? {
    connections.statusById[id]?.serverId
  }

  func fleetName(forSyncKey key: String) -> String {
    guard let machineId = machineId(forSyncKey: key) else { return key }
    return fleetMachineName(for: machineId) ?? key
  }

  private func icon(chosen: String?, reportedBy machineId: String) -> MachineIcon {
    MachineIcon(known: chosen) ?? MachineIcon(resolving: connections.reportedIcon(for: machineId))
  }
}

extension CloudMachine {
  private static let unidentifiedServerId = "local"

  fileprivate var stableServerId: String? { serverId == Self.unidentifiedServerId ? nil : serverId }
}
