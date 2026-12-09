import CodevisorClient
import CodevisorCloud
import Foundation
import Observation

@MainActor
@Observable
public final class CloudArchivedSandboxes {
  public private(set) var archived: [ServerSandbox] = []
  public private(set) var chatsBySandbox: [String: [SavedSandboxChat]] = [:]
  public private(set) var namesBySandbox: [String: String] = [:]
  public private(set) var restoring: Set<String> = []
  public private(set) var errorMessage: String?

  @ObservationIgnored private var provider: () -> (any CloudMachineProviding)? = { nil }
  @ObservationIgnored private let deviceName: String

  public init(deviceName: String) {
    self.deviceName = deviceName
  }

  public func connect(to provider: @escaping () -> (any CloudMachineProviding)?) {
    self.provider = provider
  }

  public func clearError() {
    errorMessage = nil
  }

  public func refresh() async {
    guard let cloud = provider(), let client = cloud.sandboxClient else { return }
    if let identity = cloud.appDeviceIdentity {
      try? await client.registerSandboxDevice(
        CloudSandboxDevice(deviceId: identity.deviceId, publicKey: identity.publicKey, name: deviceName))
    }
    guard let all = try? await client.sandboxes() else { return }
    archived = all.filter { $0.state == "archived" && $0.keptInCloud == true }
    for sandbox in archived where namesBySandbox[sandbox.id] == nil {
      if let name = await openPackage(of: sandbox)?.workspaceName { namesBySandbox[sandbox.id] = name }
    }
    await shareWithOtherDevices(cloud: cloud, client: client)
  }

  public func name(of sandbox: ServerSandbox) -> String {
    namesBySandbox[sandbox.id] ?? sandbox.workspaceName ?? sandbox.name
  }

  public func chats(of sandbox: ServerSandbox) async -> [SavedSandboxChat] {
    if let opened = chatsBySandbox[sandbox.id] { return opened }
    guard let payload = await openPackage(of: sandbox) else { return [] }
    let chats = SavedSandboxChat.parse(payload)
    chatsBySandbox[sandbox.id] = chats
    return chats
  }

  public func restore(_ sandbox: ServerSandbox) async -> ServerSandbox? {
    guard let cloud = provider(), let client = cloud.sandboxClient,
      let identity = cloud.appDeviceIdentity
    else { return nil }
    restoring.insert(sandbox.id)
    defer { restoring.remove(sandbox.id) }
    do {
      let sealed = try SealedPackage.parse(try await client.sandboxArchive(id: sandbox.id))
      let created = try await client.restoreSandbox(sandbox)
      let joined = try await untilJoined(created.id, client: client, cloud: cloud)
      let added = try sealed.reshare(
        secretKey: identity.secretKey, deviceId: identity.deviceId, with: [joined])
      try await client.addSandboxArchiveRecipients(
        id: sandbox.id, recipients: try JSONEncoder().encode(["recipients": added]))
      archived.removeAll { $0.id == sandbox.id }
      return created
    } catch {
      errorMessage = error.localizedDescription
      return nil
    }
  }

  private func openPackage(of sandbox: ServerSandbox) async -> SandboxPackagePayload? {
    guard let cloud = provider(), let client = cloud.sandboxClient,
      let identity = cloud.appDeviceIdentity
    else { return nil }
    do {
      let sealed = try SealedPackage.parse(try await client.sandboxArchive(id: sandbox.id))
      let opened = try sealed.open(secretKey: identity.secretKey, deviceId: identity.deviceId)
      return try JSONDecoder().decode(SandboxPackagePayload.self, from: opened)
    } catch {
      errorMessage = error.localizedDescription
      return nil
    }
  }

  private func shareWithOtherDevices(cloud: any CloudMachineProviding, client: CloudSandboxClient) async {
    guard let identity = cloud.appDeviceIdentity, !archived.isEmpty else { return }
    let devices = await accountDevices(cloud: cloud, client: client)
    for sandbox in archived {
      guard let raw = try? await client.sandboxArchive(id: sandbox.id),
        let sealed = try? SealedPackage.parse(raw), sealed.isSealed(for: identity.deviceId),
        let added = try? sealed.reshare(
          secretKey: identity.secretKey, deviceId: identity.deviceId, with: devices),
        !added.isEmpty,
        let body = try? JSONEncoder().encode(["recipients": added])
      else { continue }
      try? await client.addSandboxArchiveRecipients(id: sandbox.id, recipients: body)
    }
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
      if sandbox.state == "failed" { throw CloudArchiveRestoreError(sandbox.error) }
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
