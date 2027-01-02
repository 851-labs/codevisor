import CodevisorCore
import Foundation

extension LocalCodevisorServer {
  static let appUpdatePauseTimeout: Duration = .seconds(60)
  static let appUpdateDrainPollInterval: Duration = .seconds(1)

  @discardableResult
  public func prepareForAppUpdate(
    onStatus: @escaping @MainActor (String) -> Void = { _ in }
  ) async -> Bool {
    preparingForUpdate = true
    if let ensureTask {
      ensureTask.cancel()
      guard (try? await StartupDeadline.run(for: .seconds(20), operation: { await ensureTask.value })) != nil else {
        return false
      }
    }
    var clock = StepClock()
    lifecycleLog.note("prepareForAppUpdate: begin")
    updateRequestMonitor?.cancel()
    updateRequestMonitor = nil
    updateRequestSource?.cancel()
    updateRequestSource = nil
    guard await drainForAppUpdate(onStatus: onStatus) else {
      lifecycleLog.error("Update cancelled: the server did not pause its chats before the deadline")
      return false
    }
    lifecycleLog.note("prepareForAppUpdate: drain finished (\(clock.lap()) ms)")
    let stopped = await shutdown()
    lifecycleLog.note(
      "prepareForAppUpdate: server \(stopped ? "stopped" : "NOT stopped") (\(clock.lap()) ms, \(clock.totalMilliseconds) ms total)"
    )
    return stopped
  }

  func drainForAppUpdate(
    onStatus: @escaping @MainActor (String) -> Void,
    pauseTimeout: Duration = appUpdatePauseTimeout,
    pollInterval: Duration = appUpdateDrainPollInterval,
    scheduler: LocalServerScheduler = .continuous
  ) async -> Bool {
    guard
      let first = try? await StartupDeadline.run(
        for: .seconds(5), scheduler: scheduler,
        operation: { [client] in try await client.beginRestartDrain() })
    else {
      lifecycleLog.note("prepareForAppUpdate: server has no restart drain (or is not answering)")
      return true
    }
    lifecycleLog.note("prepareForAppUpdate: pausing \(first.remaining) live turn(s)")
    if first.isDrained { return true }
    let deadline = scheduler.now() + pauseTimeout
    while true {
      guard !Task.isCancelled, scheduler.now() < deadline else { return false }
      guard
        let state = try? await StartupDeadline.run(
          for: min(.seconds(3), deadline - scheduler.now()), scheduler: scheduler,
          operation: { [client] in try await client.restartDrainState() })
      else { return false }
      if state.isDrained { return true }
      let chats = state.remaining == 1 ? "1 chat" : "\(state.remaining) chats"
      onStatus("Pausing \(chats) for the update…")
      do { try await scheduler.sleep(pollInterval) } catch { return false }
    }
  }

  public func abandonAppUpdate() async {
    preparingForUpdate = false
    lifecycleLog.note("abandonAppUpdate: releasing the drain")
    _ = try? await StartupDeadline.run(for: .seconds(3)) { [client] in try await client.cancelRestartDrain() }
    if await isHealthy() {
      startUpdateRequestMonitor()
      return
    }
    lifecycleLog.note("abandonAppUpdate: server is down; starting it again")
    await ensureRunning()
  }

  @discardableResult
  public func shutdown() async -> Bool {
    let scheduler = startupScheduler
    let owner = ServerProcessOwnership.owner(databasePath: databasePath)
    if let managedService {
      do { try await managedService.stop() } catch {
        lifecycleLog.error("shutdown: background service could not be stopped: \(error.localizedDescription)")
        return false
      }
      if await hasStopped(previousOwner: owner) {
        finishShutdown()
        return true
      }
    }
    await askServerToShutDown(scheduler)
    let deadline = scheduler.now() + .seconds(10)
    try? await scheduler.sleep(.milliseconds(400))
    var signalled = false
    while !Task.isCancelled, scheduler.now() < deadline {
      if await hasStopped(previousOwner: owner) {
        finishShutdown()
        return true
      }
      if !signalled {
        signalled = true
        if let process, process.isRunning { process.terminate() }
        if let staleListenerTerminator {
          await staleListenerTerminator(port)
        } else {
          await ServerProcessOwnership.terminate(owner, databasePath: databasePath)
        }
      }
      try? await scheduler.sleep(.milliseconds(200))
    }
    lifecycleLog.error("shutdown: the old server still owns its process, port, or database lease")
    return false
  }

  private func askServerToShutDown(_ scheduler: LocalServerScheduler) async {
    do {
      try await StartupDeadline.run(for: .seconds(3), scheduler: scheduler) { [client] in
        try await client.requestShutdown()
      }
      lifecycleLog.note("shutdown: server acknowledged the shutdown request")
    } catch {
      lifecycleLog.note("shutdown: request not answered; checking process ownership")
    }
  }

  private func hasStopped(previousOwner: ServerProcessOwnership.Owner?) async -> Bool {
    if let shutdownProbe { return await shutdownProbe() }
    guard process?.isRunning != true else { return false }
    return await ServerProcessOwnership.hasStopped(
      port: port, databasePath: databasePath, previousOwner: previousOwner)
  }

  private func finishShutdown() {
    process = nil
    activeBootId = nil
    dataUpgradeProgress = nil
    state = .idle
    lifecycleLog.note("shutdown: server is down")
  }
}
