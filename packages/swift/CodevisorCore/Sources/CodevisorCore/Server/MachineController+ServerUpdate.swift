import CodevisorClient
import Foundation

extension MachineController {
  public var isAnyServerUpdating: Bool {
    connectionsById.values.contains { $0.updatePhase == .updating }
  }

  func isRunningSandbox(_ id: String) -> Bool {
    guard let cloud = cloudMachine(forMachineId: id), let origin = cloud.ephemeral,
      cloud.online, availability(for: id) == .ready, connectionsById[id]?.status?.isReachable == true,
      sandboxPower(forMachineId: id) == nil
    else { return false }

    return sandboxMachineProfiles.record(forDevice: cloud.deviceId, ownedBy: origin.ownerDeviceId)?.ready != false
  }

  public func refreshServerUpdates(force: Bool = false) async {
    await refreshServerUpdates(for: allMachines.map(\.id), force: force)
  }

  func refreshServerUpdates(for machineIds: [String], force: Bool) async {
    if let cloud = cloudProvider?.sandboxClient, machineIds.contains(where: { needsCloudSandboxRecord($0) }) {
      await sandboxMachineProfiles.load(from: [SandboxOwner(deviceId: CloudSandboxClient.ownerDeviceId, client: cloud)])
    }
    await withTaskGroup(of: Void.self) { group in
      for id in machineIds {
        group.addTask { await self.refreshServerUpdate(for: id, force: force) }
      }
    }
  }

  private func needsCloudSandboxRecord(_ id: String) -> Bool {
    guard let machine = cloudMachine(forMachineId: id),
      machine.ephemeral?.ownerDeviceId == CloudSandboxClient.ownerDeviceId, isRunningSandbox(id)
    else { return false }
    return sandboxMachineProfiles.record(forDevice: machine.deviceId, ownedBy: CloudSandboxClient.ownerDeviceId) == nil
  }

  private func refreshServerUpdate(for id: String, force: Bool) async {
    guard !Task.isCancelled, let connection = connectionsById[id], connection.status?.isReachable == true,
      connection.updatePhase != .updating, !isSandbox(id) || isRunningSandbox(id)
    else { return }

    if cloudProvider?.sandboxClient != nil, needsCloudSandboxRecord(id) {
      connection.serverUpdate.checkError = "Couldn’t load sandbox details."
      return
    }

    let channel = serverUpdateChannel
    do {
      let update = try await serverUpdate(for: id, client: client(for: id)).info(force, channel)
      guard !Task.isCancelled, connection.updatePhase != .updating, channel == serverUpdateChannel else { return }
      connection.updateInfo = update
    } catch {
      guard !Task.isCancelled, connection.updatePhase != .updating, channel == serverUpdateChannel, isSandbox(id)
      else { return }
      connection.serverUpdate.checkError = humanServerErrorMessage(
        error, fallback: "Couldn’t read the Codevisor version.")
    }
  }

  public func updateServer(machineId: String, harnessIds: [String] = []) async {
    if isSandbox(machineId), !isRunningSandbox(machineId) { return }
    let connection = connection(for: machineId)
    guard connection.updatePhase != .updating else { return }

    let client = client(for: machineId)
    let run = ServerUpdateRun(
      connection: connection,
      client: client,
      apply: serverUpdate(for: machineId, client: client, harnessIds: harnessIds),
      channel: serverUpdateChannel,
      machine: updateMachine(for: machineId, client: client),
      scheduler: updateScheduler,
      pollInterval: updatePollInterval,
      pollAttempts: updatePollAttempts
    )
    await run.perform()
  }

  func serverUpdate(
    for id: String, client: any CodevisorServerClienting, harnessIds: [String] = []
  ) -> ServerUpdateApply {
    if let machine = cloudMachine(forMachineId: id),
      machine.ephemeral?.ownerDeviceId == CloudSandboxClient.ownerDeviceId,
      let cloud = cloudProvider?.sandboxClient,
      let record = sandboxMachineProfiles.record(
        forDevice: machine.deviceId, ownedBy: CloudSandboxClient.ownerDeviceId),
      record.usesRunner
    {
      return .runner(cloud, id: record.id, deviceId: machine.deviceId)
    }
    return .afterHarnesses(harnessIds, client: client)
  }

  private func updateMachine(
    for machineId: String, client: any CodevisorServerClienting
  ) -> ServerUpdateRun.Machine {
    ServerUpdateRun.Machine(
      beginWaiting: { self.beginWaiting(for: machineId, reason: .updating) },
      markReady: { self.markReady(for: machineId) },
      markFailed: { self.markFailed(for: machineId, message: $0) },
      scheduleRecovery: { self.connection(for: machineId).reconnector.connectionLost() },
      resumeEventStream: { self.resumeEventStream(for: machineId) },
      refreshStatus: { await self.refreshStatus(for: machineId, afterUpdate: true) },
      refreshNavigation: { await self.refreshNavigationState(for: machineId) },
      probeDataUpgrade: { await self.probeDataUpgrade(for: machineId, client: client) }
    )
  }

  private func resumeEventStream(for machineId: String) {
    Task {
      await self.refreshStatus(for: machineId)
      await self.refreshNavigationState(for: machineId)
    }
  }
}
