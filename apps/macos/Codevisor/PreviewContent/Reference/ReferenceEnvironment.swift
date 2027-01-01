#if DEBUG
  import CodevisorCore
  import CodevisorUI
  import Foundation

  @MainActor
  enum ReferenceEnvironment {
    static func make(_ run: ReferenceRun) -> AppEnvironment {
      if let time = run.referenceTime {
        WorkingElapsedClock.shared.freezeForReference(at: Date(timeIntervalSince1970: time))
      }
      let settings = AppSettingsModel(store: InMemoryStore())
      if run.completedOnboarding { settings.completeOnboarding(importExternalSessions: false) }
      settings.setShareAnalytics(false)
      settings.setShareCrashReports(false)
      for (key, value) in run.preferences { ClientPreferences.shared.set(value, forKey: key) }
      let update = AppUpdateModel(currentVersion: run.appVersion)
      update.checkHandler = {}
      if let latest = run.latestAppVersion { update.reportAvailable(version: latest, releasePageURL: nil) }
      let environment = AppEnvironment(
        configCache: ConfigOptionCache(store: InMemoryStore()), settings: settings, appUpdate: update,
        machineClientFactory: clients(run))
      let roster = ReferenceRoster(run.machines)
      environment.machines.cloudProvider = roster
      environment.machines.cloudConnectionChanged(isConnected: true)
      return environment
    }

    private static func clients(_ run: ReferenceRun) -> MachineController.ClientFactory? {
      guard run.localMachine == true, let local = run.machines.first else { return nil }
      return { machine in
        let target = run.machines.first { "cloud:" + $0.deviceId == machine.id } ?? local
        return CodevisorServerClient(config: .init(baseURL: target.url), machineId: machine.id)
      }
    }

    static func disconnect(_ deviceId: String, in environment: AppEnvironment) {
      (environment.machines.cloudProvider as? ReferenceRoster)?.disconnect(deviceId)
      environment.machines.connectionLost(machineId: "cloud:\(deviceId)")
    }

    static func connect(_ environment: AppEnvironment) async {
      await environment.prepareAllMachines()
      let center = environment.updateCenter
      await center.refresh()
      guard let run = ReferenceRun.current, let expected = run.expectedUpdates else { return }
      for _ in 0..<20 {
        if center.availableCount == expected { break }
        try? await Task.sleep(for: .milliseconds(500))
        await center.refresh()
      }
      let updates = center.components.filter(\.updateAvailable).map(\.id)
      let report = "\(center.availableCount) updates available\n" + updates.joined(separator: "\n")
      try? report.write(toFile: run.readyFile + ".updates", atomically: true, encoding: .utf8)
    }
  }

  @MainActor
  @Observable
  private final class ReferenceRoster: CloudMachineProviding {
    let isCloudSignedIn = true
    let isCloudRosterVerified = true
    private(set) var cloudMachines: [CloudMachine]
    private let addresses: [String: URL]

    init(_ machines: [ReferenceRun.Machine]) {
      let now = ISO8601DateFormatter().string(from: .now)
      cloudMachines = machines.map {
        CloudMachine(
          deviceId: $0.deviceId, name: $0.name, icon: $0.icon, os: $0.os, publicKey: "reference",
          tunnel: .init(endpointId: $0.deviceId), online: $0.online,
          lastSeenAt: now)
      }
      addresses = Dictionary(uniqueKeysWithValues: machines.map { ($0.deviceId, $0.url) })
    }

    func disconnect(_ deviceId: String) {
      guard let index = cloudMachines.firstIndex(where: { $0.deviceId == deviceId }) else { return }
      cloudMachines[index].online = false
    }

    func loopbackBaseURL(for machine: CloudMachine) -> URL? {
      addresses[machine.deviceId]
    }

    func relayServerConfig(for machine: CloudMachine) -> CodevisorServerConfig? {
      relayServerConfig(forDeviceId: machine.deviceId)
    }

    func relayServerConfig(forDeviceId deviceId: String) -> CodevisorServerConfig? {
      addresses[deviceId].map { CodevisorServerConfig(baseURL: $0) }
    }
  }
#endif
