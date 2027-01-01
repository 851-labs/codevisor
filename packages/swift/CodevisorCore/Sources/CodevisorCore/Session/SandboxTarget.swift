import CodevisorClient
import Foundation

public struct SandboxTarget: Equatable, Hashable, Sendable, Identifiable {
  public let profileId: String
  public let profileName: String
  public let vendorId: String
  public let machineNoun: String
  public let hostMachineId: String?
  public let waitsForSend: Bool

  public var id: String { profileId }
  public var runsInCloud: Bool { RoutedSandboxClient.cloudHostedVendors.contains(vendorId) }

  public init(
    profileId: String,
    profileName: String,
    vendorId: String,
    machineNoun: String,
    hostMachineId: String? = nil,
    waitsForSend: Bool = false
  ) {
    self.profileId = profileId
    self.profileName = profileName
    self.vendorId = vendorId
    self.machineNoun = machineNoun
    self.hostMachineId = hostMachineId
    self.waitsForSend = waitsForSend
  }

  public init(profile: ServerSandboxProfile, vendor: ServerSandboxVendor?, provider: ServerSandboxProvider?) {
    self.init(
      profileId: profile.id,
      profileName: profile.name,
      vendorId: profile.vendor,
      machineNoun: vendor?.sandboxNoun ?? "sandbox",
      hostMachineId: profile.machineId(vendor: vendor, provider: provider),
      waitsForSend: Self.waitsForSend(profile)
    )
  }

  private static func waitsForSend(_ profile: ServerSandboxProfile) -> Bool {
    if profile.vendor == "runpod" { return true }
    guard ["instabox", "daytona"].contains(profile.vendor) else { return false }
    let platform = profile.values["platform"]
    return platform == .string("darwin") || platform == .string("win32")
  }

  @MainActor
  func creator(machines: MachineController?, composer: (any CodevisorServerClienting)?) -> (any SandboxClienting)? {
    if runsInCloud, let cloud = machines?.cloudProvider?.sandboxClient { return cloud }
    guard let host = hostMachineId else { return composer }
    return machines?.client(forServerId: host)
  }

  func unavailableMessage(_ availability: SandboxProfileAvailability?) -> String? {
    switch availability {
    case let .unavailable(reason): return "\(profileName) can't start. \(Self.sentence(reason))"
    case let .full(reason): return "\(profileName) is full. \(Self.sentence(reason))"
    case .checking, .available, nil: return nil
    }
  }

  private static func sentence(_ reason: String) -> String {
    reason.hasSuffix(".") ? reason : "\(reason)."
  }

  var unreachableHostMessage: String {
    guard hostMachineId != nil else {
      return "Sandboxes need the Codevisor server. Start it and try again."
    }
    return "The Mac that runs \(profileName) isn't connected. Open Codevisor there and try again."
  }
}
