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
      guard !Task.isCancelled, connection.serverUpdate.observer == nil, connection.updatePhase != .updating,
        channel == serverUpdateChannel
      else { return }
      connection.updateInfo = update
      if id != CodevisorMachine.local.id { restoreUpdate(update, on: connection) }
    } catch {
      guard !Task.isCancelled, connection.updatePhase != .updating, channel == serverUpdateChannel, isSandbox(id)
      else { return }
      connection.serverUpdate.checkError = humanServerErrorMessage(
        error, fallback: "Couldn’t read the Codevisor version.")
    }
  }

  private func restoreUpdate(_ info: ServerUpdateInfo, on connection: MachineConnection) {
    guard info.updateAvailable else {
      connection.updatePhase = .idle
      return
    }
    if let active = info.activeUpdate {
      observeUpdate(on: connection, resuming: active)
    } else if let report = info.lastApply, report.resolvedState == .failed,
      report.targetVersion == nil || report.targetVersion == info.latestVersion
    {
      connection.updatePhase = .failed(report.failureReason)
    }
  }

  public func updateServer(machineId: String, harnessIds: [String] = []) async {
    let connection = connection(for: machineId)
    if let observer = connection.serverUpdate.observer { return await observer.value }
    if isSandbox(machineId), !isRunningSandbox(machineId) { return }
    guard connection.updatePhase != .updating else { return }
    await observeUpdate(on: connection, harnessIds: harnessIds).value
  }

  @discardableResult
  private func observeUpdate(
    on connection: MachineConnection, harnessIds: [String] = [], resuming: ServerUpdateApplied? = nil
  ) -> Task<Void, Never> {
    let machineId = connection.machineId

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
    connection.updatePhase = .updating
    let observer = Task {
      await run.perform(resuming: resuming)
      connection.serverUpdate.observer = nil
    }
    connection.serverUpdate.observer = observer
    return observer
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
