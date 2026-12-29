import CodevisorClient
import Foundation
import Observation

public enum SandboxProfileAvailability: Equatable, Sendable {
  case checking
  case available
  case unavailable(String)
  case full(String)

  nonisolated init(_ answer: ServerSandboxAvailability) {
    guard let reason = answer.disabledReason else {
      self = .available
      return
    }
    self = answer.full == true ? .full(reason) : .unavailable(reason)
  }
}

public struct SandboxProfileChoice: Equatable, Identifiable, Sendable {
  public let target: SandboxTarget
  public let availability: SandboxProfileAvailability

  public var id: String { target.id }

  public init(target: SandboxTarget, availability: SandboxProfileAvailability) {
    self.target = target
    self.availability = availability
  }
}

public enum SandboxHostConnection: Sendable {
  case ready(any SandboxClienting)
  case starting
  case unreachable
}

public struct SandboxProfilesLoadKey: Equatable, Sendable {
  let composerId: String
  let hasCloudClient: Bool
  let machineAvailabilities: [String: ServerAvailability]
  let machineServerIds: [String: String?]
  let revision: Int
}

@MainActor
@Observable
public final class SandboxProfileCatalog {
  static let disconnectedHostReason = "Its Mac isn't connected"

  private var targets: [SandboxTarget] = []
  private var answersByComposer: [String: [String: SandboxProfileAvailability]] = [:]
  private var checkingByComposer: [String: Set<String>] = [:]

  public init() {}

  func reset() {
    targets = []
    answersByComposer = [:]
    checkingByComposer = [:]
  }

  public func choices(for composerId: String) -> [SandboxProfileChoice] {
    targets.map { SandboxProfileChoice(target: $0, availability: availability(of: $0.profileId, for: composerId)) }
  }

  public func availability(of profileId: String, for composerId: String) -> SandboxProfileAvailability {
    if checkingByComposer[composerId]?.contains(profileId) == true { return .checking }
    return answersByComposer[composerId]?[profileId] ?? .checking
  }

  public func load(
    composerId: String,
    from composer: any SandboxClienting,
    host: (String) -> SandboxHostConnection
  ) async {
    guard let loaded = await Self.targets(from: composer), !Task.isCancelled else { return }
    targets = loaded

    let checks = Self.availabilityChecks(for: loaded, composer: composer, host: host)
    checkingByComposer[composerId] = Set(checks.sources.flatMap(\.profileIds) + checks.startingProfileIds)
    for profileId in checks.disconnectedProfileIds {
      setAnswer(.unavailable(Self.disconnectedHostReason), for: profileId, composerId: composerId)
    }
    await withTaskGroup(of: ([String], [String: SandboxProfileAvailability]?).self) { group in
      for check in checks.sources {
        group.addTask { (check.profileIds, await Self.availability(from: check.client)) }
      }
      for await (profileIds, answer) in group {
        guard !Task.isCancelled else { return }
        record(answer, for: profileIds, composerId: composerId)
      }
    }
  }

  private func record(
    _ answer: [String: SandboxProfileAvailability]?,
    for profileIds: [String],
    composerId: String
  ) {
    for profileId in profileIds {
      checkingByComposer[composerId]?.remove(profileId)
      if let answer {
        setAnswer(answer[profileId] ?? .available, for: profileId, composerId: composerId)
      } else if answersByComposer[composerId]?[profileId] == nil {
        setAnswer(.available, for: profileId, composerId: composerId)
      }
    }
  }

  private func setAnswer(_ answer: SandboxProfileAvailability, for profileId: String, composerId: String) {
    answersByComposer[composerId, default: [:]][profileId] = answer
  }

  private static func targets(from composer: any SandboxClienting) async -> [SandboxTarget]? {
    async let vendors = composer.sandboxVendors()
    async let providers = composer.sandboxProviders()
    async let profiles = composer.sandboxProfiles()
    guard let vendors = try? await vendors, let providers = try? await providers, let profiles = try? await profiles
    else { return nil }
    return profiles.map { profile in
      SandboxTarget(
        profile: profile, vendor: vendors.vendor(profile.vendor),
        provider: providers.first { $0.id == profile.providerId })
    }
  }

  private struct AvailabilityChecks {
    var sources: [AvailabilitySource] = []
    var startingProfileIds: [String] = []
    var disconnectedProfileIds: [String] = []
  }

  private struct AvailabilitySource: Sendable {
    let client: any SandboxClienting
    let profileIds: [String]
  }

  private static func availabilityChecks(
    for targets: [SandboxTarget],
    composer: any SandboxClienting,
    host: (String) -> SandboxHostConnection
  ) -> AvailabilityChecks {
    var profileIdsByHost: [String?: [String]] = [:]
    for target in targets {
      profileIdsByHost[target.hostMachineId, default: []].append(target.profileId)
    }

    var checks = AvailabilityChecks()
    for (hostId, profileIds) in profileIdsByHost {
      switch availabilityHost(forHost: hostId, composer: composer, host: host) {
      case let .ready(client): checks.sources.append(AvailabilitySource(client: client, profileIds: profileIds))
      case .starting: checks.startingProfileIds += profileIds
      case .unreachable: checks.disconnectedProfileIds += profileIds
      }
    }
    return checks
  }

  private static func availabilityHost(
    forHost hostId: String?,
    composer: any SandboxClienting,
    host: (String) -> SandboxHostConnection
  ) -> SandboxHostConnection {
    guard let hostId else { return .ready(composer) }
    return host(hostId)
  }

  private nonisolated static func availability(
    from client: any SandboxClienting
  ) async -> [String: SandboxProfileAvailability]? {
    guard let entries = try? await client.sandboxAvailability() else { return nil }
    return Dictionary(
      entries.map { ($0.profileId, SandboxProfileAvailability($0)) },
      uniquingKeysWith: { first, _ in first }
    )
  }
}
