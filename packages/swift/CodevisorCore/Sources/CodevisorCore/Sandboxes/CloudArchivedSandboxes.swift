import CodevisorClient
import CodevisorCloud
import Foundation
import Observation

@MainActor
@Observable
public final class CloudArchivedSandboxes {
  public private(set) var errorMessage: String?

  @ObservationIgnored private var provider: () -> (any CloudMachineProviding)? = { nil }
  @ObservationIgnored private var machineHolds: (UUID) -> Bool = { _ in false }
  @ObservationIgnored private var machineOf: (UUID) -> String = { _ in "" }
  @ObservationIgnored private var publish: ([Workspace]) -> Void = { _ in }
  @ObservationIgnored private var kept: [String: ServerSandbox] = [:]
  @ObservationIgnored private var names: [String: String] = [:]
  @ObservationIgnored private var restoring: Set<String> = []
  @ObservationIgnored private var isRefreshing = false
  @ObservationIgnored private var onlineGuests: Set<String> = []
  @ObservationIgnored private var sharedWith: [String: Set<String>] = [:]
  private let migration: SandboxArchiveMigration?

  public init(cache: ClientCache? = nil) {
    migration = cache.map(SandboxArchiveMigration.init)
  }

  func connect(
    to provider: @escaping () -> (any CloudMachineProviding)?,
    machineHolds: @escaping (UUID) -> Bool,
    machineOf: @escaping (UUID) -> String,
    publish: @escaping ([Workspace]) -> Void
  ) {
    self.provider = provider
    self.machineHolds = machineHolds
    self.machineOf = machineOf
    self.publish = publish
  }

  public func clearError() {
    errorMessage = nil
  }

  func machinesChanged() async {
    guard let cloud = provider(), cloud.isCloudRosterVerified else { return }
    let guests = Set(
      cloud.cloudMachines.filter {
        $0.online && $0.ephemeral?.ownerDeviceId == "codevisor-cloud"
      }.map(\.deviceId))
    let joined = guests.subtracting(onlineGuests)
    onlineGuests = guests
    if !joined.isEmpty { await refresh() }
  }

  public func refresh() async {
    guard !isRefreshing, let cloud = provider(), let client = cloud.sandboxClient else { return }
    isRefreshing = true
    defer { isRefreshing = false }
    if let identity = cloud.appDeviceIdentity {
      try? await client.registerSandboxDevice(
        CloudSandboxDevice(deviceId: identity.deviceId, publicKey: identity.publicKey, name: ThisDevice.name))
    }
    guard let all = try? await client.sandboxes() else { return }
    if let identity = cloud.appDeviceIdentity {
      for sandbox in all
      where sandbox.createdOn == "codevisor-cloud"
        && [.bootstrapping, .syncing, .cloning].contains(sandbox.resolvedState)
        && sandbox.keptInCloud == true && sandbox.restoresWorkspace == true && sandbox.cloudRecovery != true
      {
        await shareCheckpoint(sandbox, cloud: cloud, identity: identity, client: client)
      }
    }
    let waiting = all.filter { $0.resolvedState == .archived && $0.keptInCloud == true }
    keep(waiting)
    await migration?.run(all, client: client)
    let sharing = waiting.filter { $0.cloudRecovery != true }
    guard let identity = cloud.appDeviceIdentity, !sharing.isEmpty else { return }
    let devices = await accountDevices(cloud: cloud, client: client)
    for sandbox in sharing {
      await catchUp(on: sandbox, devices: devices, identity: identity, client: client)
    }
    publishKept()
  }

  public func sandbox(forWorkspace id: UUID) -> ServerSandbox? {
    kept.values.first { $0.workspaceId.flatMap(UUID.init(uuidString:)) == id }
  }

  public func restore(_ sandbox: ServerSandbox) async {
    guard let cloud = provider(), let client = cloud.sandboxClient, !restoring.contains(sandbox.id)
    else { return }
    restoring.insert(sandbox.id)
    publishKept()
    do {
      if sandbox.cloudRecovery == true {
        _ = try await client.restoreSandbox(sandbox)
        return
      }
      guard let identity = cloud.appDeviceIdentity else {
        throw CloudArchiveRestoreError("Sign in on a device that can open this archive.")
      }
      let sealed = try SealedPackage.parse(try await client.sandboxArchive(id: sandbox.id))
      let created = try await client.restoreSandbox(sandbox)
      let joined = try await untilJoined(created.id, client: client, cloud: cloud)
      let added = try sealed.reshare(secretKey: identity.secretKey, deviceId: identity.deviceId, with: [joined])
      try await client.addSandboxArchiveRecipients(
        id: sandbox.id, recipients: try JSONEncoder().encode(["recipients": added]))
    } catch {
      errorMessage = error.localizedDescription
      restoring.remove(sandbox.id)
      publishKept()
    }
  }

  private func shareCheckpoint(
    _ sandbox: ServerSandbox, cloud: any CloudMachineProviding, identity: CloudAppDeviceIdentity,
    client: CloudSandboxClient
  ) async {
    guard let deviceId = sandbox.deviceId, sharedWith[sandbox.id]?.contains(deviceId) != true else { return }
    if !cloud.cloudMachines.contains(where: { $0.deviceId == deviceId }) {
      await cloud.refreshCloudMachines()
    }
    guard cloud.isCloudRosterVerified, let machine = cloud.cloudMachines.first(where: { $0.deviceId == deviceId }),
      machine.ephemeral?.ownerDeviceId == "codevisor-cloud", machine.ephemeral?.provider == sandbox.vendor
    else { return }
    let device = SealedPackage.Device(deviceId: deviceId, publicKey: machine.publicKey)
    await catchUp(on: sandbox, devices: [device], identity: identity, client: client)
  }

  private func keep(_ waiting: [ServerSandbox]) {
    var next = Dictionary(waiting.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    for (id, sandbox) in kept where next[id] == nil && !isHeldByAMachine(sandbox) {
      next[id] = sandbox
    }
    kept = next.filter { !isHeldByAMachine($0.value) }
    restoring.formIntersection(kept.keys)
    publishKept()
  }

  private func isHeldByAMachine(_ sandbox: ServerSandbox) -> Bool {
    sandbox.workspaceId.flatMap(UUID.init(uuidString:)).map(machineHolds) ?? false
  }

  private func publishKept() {
    publish(kept.values.compactMap(workspace))
  }

  private func workspace(_ sandbox: ServerSandbox) -> Workspace? {
    guard let id = sandbox.workspaceId.flatMap(UUID.init(uuidString:)),
      let projectId = sandbox.projectId.flatMap(UUID.init(uuidString:))
    else { return nil }
    let machineId = machineOf(projectId)
    var workspace = Workspace(
      id: id, name: names[sandbox.id] ?? sandbox.workspaceName ?? sandbox.name, hasCustomName: true,
      rootDirectory: nil, serverId: machineId, projectId: projectId, centerTabs: [.placeholder()],
      createdAt: sandbox.createdAt.flatMap { try? ServerDateCoding.date(from: $0) } ?? Date(), isArchived: true,
      isServerSynced: true)
    workspace.archivedAt = sandbox.archivedAt.flatMap { try? ServerDateCoding.date(from: $0) }
    workspace.hostServerId = machineId
    workspace.isRestoring = restoring.contains(sandbox.id)
    return workspace
  }

  private func catchUp(
    on sandbox: ServerSandbox, devices: [SealedPackage.Device], identity: CloudAppDeviceIdentity,
    client: CloudSandboxClient
  ) async {
    let readingName = sandbox.resolvedState == .archived && names[sandbox.id] == nil
    let deviceIds = Set(devices.map(\.deviceId))
    let sharing = sharedWith[sandbox.id] != deviceIds
    guard readingName || sharing, let raw = try? await client.sandboxArchive(id: sandbox.id),
      let opened = await SandboxPackageOpener.open(
        raw, as: identity, readingName: readingName, sharingWith: sharing ? devices : [])
    else { return }
    if let name = opened.workspaceName { names[sandbox.id] = name }
    if !opened.sharedWith.isEmpty, let body = try? JSONEncoder().encode(["recipients": opened.sharedWith]) {
      guard (try? await client.addSandboxArchiveRecipients(id: sandbox.id, recipients: body)) != nil else { return }
    }
    sharedWith[sandbox.id] = deviceIds
  }

  private func accountDevices(
    cloud: any CloudMachineProviding, client: CloudSandboxClient
  ) async -> [SealedPackage.Device] {
    let machines = cloud.cloudMachines.filter { $0.ephemeral == nil }.map {
      SealedPackage.Device(deviceId: $0.deviceId, publicKey: $0.publicKey)
    }
    let apps = ((try? await client.sandboxDevices()) ?? []).map {
      SealedPackage.Device(deviceId: $0.deviceId, publicKey: $0.publicKey)
    }
    return machines + apps
  }

  private func untilJoined(
    _ id: String, client: CloudSandboxClient, cloud: any CloudMachineProviding
  ) async throws -> SealedPackage.Device {
    for _ in 0..<300 {
      let sandbox = try await client.sandbox(id: id)
      if sandbox.resolvedState == .failed { throw CloudArchiveRestoreError(sandbox.error) }
      if let deviceId = sandbox.deviceId {
        await cloud.refreshCloudMachines()
        if let machine = cloud.cloudMachines.first(where: { $0.deviceId == deviceId }) {
          return SealedPackage.Device(deviceId: deviceId, publicKey: machine.publicKey)
        }
      }
      try await Task.sleep(for: .seconds(2))
    }
    throw CloudArchiveRestoreError("The new sandbox took too long to join your account")
  }
}

public struct CloudArchiveRestoreError: LocalizedError {
  let message: String

  init(_ message: String?) {
    self.message = message ?? "The new sandbox couldn't start"
  }

  public var errorDescription: String? { message }
}
