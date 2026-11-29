import AppKit
import CodevisorCore
import Observation

final class AppUpkeep {
  private static let refreshInterval: Duration = .seconds(5 * 60)

  private let environment: AppEnvironment
  private var tasks: [Task<Void, Never>] = []

  init(environment: AppEnvironment) {
    self.environment = environment
  }

  func start() {
    guard tasks.isEmpty else { return }

    tasks = [
      Task { await environment.cloud.bootstrap() },
      Task { await keepUpdatesCurrent() },
      Task { await recoverAfterNetworkChanges() },
      Task { await recoverAfterWake() },
    ]
  }

  private func keepUpdatesCurrent() async {
    await environment.updateCenter.resumePendingSessionIfNeeded()
    await environment.updateCenter.refresh()
    while !Task.isCancelled {
      try? await Task.sleep(for: Self.refreshInterval)
      guard !Task.isCancelled else { return }

      environment.machines.ensureBackgroundConnections()
      await environment.updateCenter.backgroundRefresh()
      await environment.configSync.synchronizeAll()
    }
  }

  private func recoverAfterNetworkChanges() async {
    let networkPath = environment.networkPath
    for await _ in Observations({ networkPath.recoveryToken }).dropFirst() {
      await environment.recoverConnections()
    }
  }

  private func recoverAfterWake() async {
    let wakes = NSWorkspace.shared.notificationCenter
      .notifications(named: NSWorkspace.didWakeNotification)
      .map { _ in }
    for await _ in wakes {
      await environment.recoverConnections()
    }
  }
}
