import CodevisorCloud
import Foundation

enum SandboxPackageOpener {
  struct Opened: Sendable {
    let workspaceName: String?
    let sharedWith: [SealedPackage.Recipient]
  }

  @concurrent
  static func open(
    _ raw: String,
    as identity: CloudAppDeviceIdentity,
    readingName: Bool,
    sharingWith devices: [SealedPackage.Device]
  ) async -> Opened? {
    guard let sealed = try? SealedPackage.parse(raw), sealed.isSealed(for: identity.deviceId) else { return nil }
    let name = readingName ? (try? payload(of: sealed, as: identity))?.workspaceName : nil
    let shared =
      devices.isEmpty
      ? [] : (try? sealed.reshare(secretKey: identity.secretKey, deviceId: identity.deviceId, with: devices)) ?? []
    return Opened(workspaceName: name, sharedWith: shared)
  }

  @concurrent
  static func chats(_ raw: String, as identity: CloudAppDeviceIdentity) async throws -> [SavedSandboxChat] {
    SavedSandboxChat.parse(try payload(of: try SealedPackage.parse(raw), as: identity))
  }

  private static func payload(
    of sealed: SealedPackage, as identity: CloudAppDeviceIdentity
  ) throws
    -> SandboxPackagePayload
  {
    let opened = try sealed.open(secretKey: identity.secretKey, deviceId: identity.deviceId)
    return try JSONDecoder().decode(SandboxPackagePayload.self, from: opened)
  }
}
