import Foundation

public struct SandboxUpdateGroup: Identifiable, Equatable, Sendable {
  public struct ID: Hashable, Sendable {
    public let vendor: String
    let accountId: String?
  }

  public let id: ID
  public let title: String
  let servers: [UpdateComponent]

  public var machineIds: [String] { servers.map(\.machineId) }
  public var updateAvailable: Bool { servers.contains(where: \.updateAvailable) }
  public var isUpdating: Bool { servers.contains { $0.phase == .updating } }
  public var hasUncheckedServers: Bool { !uncheckedServers.isEmpty }
  public var uncheckedServers: [UpdateComponent] {
    servers.filter { $0.installedVersion == nil || $0.versionCheckError != nil }
  }

  public var failures: [UpdateComponent] { servers.filter(\.isFailed) }

  public var detailText: String {
    if let active = servers.first(where: { $0.phase == .updating }) {
      return "\(active.machineName) · \(active.detailText)"
    }
    if let first = failures.first {
      return failures.count == 1 ? "\(first.machineName) · \(first.detailText)" : "\(failures.count) updates failed"
    }
    let running = "\(servers.count) running"
    let pending = servers.filter(\.updateAvailable)
    if hasUncheckedServers {
      let updates = pending.isEmpty ? "" : " · \(pending.count) to update"
      return "\(running)\(updates) · \(uncheckedServers.count) unchecked"
    }
    if !pending.isEmpty {
      let versions = Set(pending.compactMap(\.latestVersion))
      if pending.count == servers.count, versions.count == 1, let version = versions.first {
        return "\(running) · \(version) available"
      }
      return "\(running) · \(pending.count) to update"
    }
    return "\(running) · Up to date"
  }

  @MainActor
  static func groups(in machines: MachineController) -> [Self] {
    var members: [ID: [UpdateComponent]] = [:]
    var titles: [ID: String] = [:]
    for machine in machines.allMachines {
      guard let cloud = machines.cloudMachine(forMachineId: machine.id), let origin = cloud.ephemeral,
        let connection = machines.connectionsById[machine.id],
        connection.updatePhase != .idle || machines.isRunningSandbox(machine.id)
      else { continue }

      let record = machines.sandboxMachineProfiles.record(forDevice: cloud.deviceId, ownedBy: origin.ownerDeviceId)
      let id = ID(vendor: origin.provider, accountId: record?.accountId)
      titles[id] = origin.providerName + (record?.accountName.map { " · \($0)" } ?? "")
      let server = UpdateComponent.server(machine: machine, connection: connection, sandboxProvider: id)
      members[id, default: []].append(server)
    }
    return members.map { id, servers in
      Self(id: id, title: titles[id] ?? id.vendor, servers: servers)
    }.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
  }
}
