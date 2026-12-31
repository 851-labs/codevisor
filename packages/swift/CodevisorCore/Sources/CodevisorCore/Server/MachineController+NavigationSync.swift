import ACPKit
import Foundation

extension MachineController {
  static let shellSyncEventKinds: Set<String> = [
    "navigation.changed",
    "harness.lifecycle.updated",
    "harness.auth.updated",
    "harness.notice",
    "mcp.updated",
    "plugin.subscriptions.updated",
    "bot.updated",
    "thread.message",
    "feed.changed",
    "update.changed",
    "server.features.updated",
    "restart.drain.updated",
    "update.run.updated",
    "sync.changed",
  ]

  private static let navigationRefreshDelay: Duration = .milliseconds(300)
  private static let navigationSyncTimeout: Duration = .seconds(30)

  func startEventSync(
    serverId: String,
    client: any CodevisorServerClienting,
    since initialCursor: Int
  ) {
    let connection = connection(for: serverId)
    connection.navigationSync.eventStreamTask?.cancel()
    connection.navigationSync.eventStreamTask = Task { [weak self] in
      await connection.serverUpdate.loadRestartDrain(from: client)
      await connection.serverUpdate.loadUpdateRun(from: client)
      do {
        for try await event in client.shellEventStream(
          since: max(0, initialCursor),
          handledKinds: Self.shellSyncEventKinds
        ) {
          guard let self, !Task.isCancelled else { return }
          await self.handleSyncEvent(event, serverId: serverId, client: client)
        }
        guard !Task.isCancelled else { return }
        connection.navigationSync.eventStreamTask = nil
        self?.navigationConnectionLost("The navigation event stream disconnected.", serverId: serverId)
      } catch {
        Log.machines.error(
          "Event sync for \(serverId, privacy: .public) failed; resubscribing: \(String(describing: error), privacy: .public)"
        )
        guard let self, !Task.isCancelled else { return }
        connection.navigationSync.eventStreamTask = nil
        self.navigationStreamFailed(error, serverId: serverId, client: client)
      }
    }
  }

  public func stopEventSync() {
    for connection in connectionsById.values {
      connection.cancelSyncWork()
    }
  }

  func stopEventSync(for machineId: String) {
    connectionsById[machineId]?.navigationSync.stopEventStream()
  }

  private func handleSyncEvent(
    _ event: ServerEventEnvelope, serverId: String, client: any CodevisorServerClienting
  ) async {
    Diagnostics.noteSyncEvent(
      machineIsLocal: serverId == CodevisorMachine.local.id,
      kind: event.kind
    )
    switch event.kind {
    case "navigation.changed":
      await applyNavigationChange(event.payload, serverId: serverId, client: client)
    case "harness.lifecycle.updated":
      onHarnessLifecycleChanged?(serverId)
    case "harness.auth.updated":
      onHarnessAuthChanged?(serverId)
    case "harness.notice":
      if let notice = ShellSyncPayload.decoded(ServerHarnessNotice.self, from: event.payload) {
        onHarnessNotice?(notice)
      }
    case "mcp.updated":
      onMcpStateChanged?(serverId)
    case "plugin.subscriptions.updated":
      pluginSubscriptionsRevision += 1
    case "bot.updated":
      onBotsChanged?(serverId)
    case "thread.message":
      noteThreadMessage(event.payload, serverId: serverId)
    case "feed.changed":
      noteFeedChange(event.payload, serverId: serverId)
    case "update.changed":
      if let info = ShellSyncPayload.decoded(ServerUpdateInfo.self, from: event.payload) {
        connection(for: serverId).updateInfo = info
      }
    case "server.features.updated":
      await refreshStatus(for: serverId)
    case "restart.drain.updated":
      if let drain = ShellSyncPayload.decoded(ServerRestartDrainState.self, from: event.payload) {
        connection(for: serverId).restartDrain = drain
      }
    case "update.run.updated":
      if let run = ShellSyncPayload.decoded(ServerUpdateRunState.self, from: event.payload) {
        connection(for: serverId).updateRun = run
      }
    case "sync.changed":
      if let document = ShellSyncPayload.decoded(ServerSyncDocument.self, from: event.payload) {
        noteSandboxChange(in: document.namespace)
        onSyncChanged?(serverId, document)
      }
    default:
      break
    }
  }

  private func noteThreadMessage(_ payload: JSONValue, serverId: String) {
    guard let posted = ShellSyncPayload.decoded(ServerThreadMessageEvent.self, from: payload) else { return }

    onThreadMessage?(serverId, posted)
  }

  private func noteFeedChange(_ payload: JSONValue, serverId: String) {
    guard let event = ShellSyncPayload.decoded(ServerFeedChangeEvent.self, from: payload) else { return }

    onFeedChanged?(serverId, event.change)
  }

  private func noteSandboxChange(in namespace: String) {
    if SandboxSettingsModel.syncNamespaces.contains(namespace) {
      sandboxAvailabilityRevision += 1
      sandboxSettingsRevision += 1
    } else if namespace == SandboxMachineProfiles.recordsNamespace {
      sandboxSettingsRevision += 1
      Task { await cloudProvider?.refreshCloudMachines() }
    }
  }

  private func applyNavigationChange(
    _ payload: JSONValue, serverId: String, client: any CodevisorServerClienting
  ) async {
    let delta: ServerNavigationDelta
    do {
      delta = try await ShellSyncPayload.navigationDelta(payload)
    } catch {
      navigationNeedsSnapshot(String(describing: error), serverId: serverId, client: client)
      return
    }
    if Self.endsWork(delta) { sandboxAvailabilityRevision += 1 }
    guard let navigationStore else { return }
    guard await navigationStore.apply(delta, machineId: serverId) else {
      scheduleNavigationRefresh(serverId: serverId, client: client)
      return
    }

    let changed = Set(delta.sessions.compactMap { UUID(uuidString: $0.id) })
    notifySessionStatesChanged(serverId: serverId) { changed.contains($0.id) }
  }

  private static func endsWork(_ delta: ServerNavigationDelta) -> Bool {
    delta.workspaces.contains(where: \.isArchived)
      || delta.deleted.contains { $0.table == "workspaces" || $0.table == "sessions" }
  }

  func scheduleNavigationRefresh(serverId: String, client: any CodevisorServerClienting) {
    guard !Task.isCancelled else { return }
    let connection = connection(for: serverId)
    guard connection.navigationSync.pendingRefreshTask == nil else { return }

    let clock = navigationClock
    connection.navigationSync.pendingRefreshTask = Task { [weak self] in
      try? await clock.sleep(for: Self.navigationRefreshDelay)
      guard let self, !Task.isCancelled else { return }
      connection.navigationSync.pendingRefreshTask = nil
      await self.synchronizeNavigationState(
        serverId: serverId,
        client: client,
        presentation: .background
      )
    }
  }

  public func refreshNavigationState(for serverId: String) async {
    await synchronizeNavigationState(
      serverId: serverId,
      client: client(for: serverId),
      presentation: .background
    )
  }

  func synchronizeNavigationState(
    serverId: String,
    client: any CodevisorServerClienting,
    presentation: NavigationSyncPresentation
  ) async {
    let connection = connection(for: serverId)
    if let existing = connection.navigationSync.task {
      await joinNavigationSync(
        existing, on: connection, serverId: serverId, client: client, presentation: presentation)
      return
    }

    await runNavigationSync(on: connection, serverId: serverId, client: client, presentation: presentation)
  }

  private func joinNavigationSync(
    _ existing: Task<Void, Never>, on connection: MachineConnection,
    serverId: String, client: any CodevisorServerClienting, presentation: NavigationSyncPresentation
  ) async {
    if presentation == .catchUp {
      connection.navigationSync.beginCatchUp()
    }
    await existing.value
    guard connection.navigationSync.isWaitingForCatchUp else { return }

    await synchronizeNavigationState(serverId: serverId, client: client, presentation: presentation)
  }

  private func runNavigationSync(
    on connection: MachineConnection,
    serverId: String, client: any CodevisorServerClienting, presentation: NavigationSyncPresentation
  ) async {
    let task = Task { [weak self] in
      guard let self else { return }
      await self.performNavigationSynchronization(serverId: serverId, client: client, presentation: presentation)
    }
    let token = connection.navigationSync.begin(task)
    let watchdog = startNavigationSyncWatchdog(
      for: task, token: token, on: connection, serverId: serverId)

    await task.value
    watchdog.cancel()
    connection.navigationSync.finish(token)
  }

  private func startNavigationSyncWatchdog(
    for task: Task<Void, Never>, token: UUID, on connection: MachineConnection, serverId: String
  ) -> Task<Void, Never> {
    let clock = navigationClock
    return Task {
      try? await clock.sleep(for: Self.navigationSyncTimeout)
      guard !Task.isCancelled, connection.navigationSync.isRunning(token) else { return }

      task.cancel()
      connection.navigationSync.end()
      navigationConnectionLost("Timed out syncing with this machine.", serverId: serverId)
    }
  }

  private func performNavigationSynchronization(
    serverId: String,
    client: any CodevisorServerClienting,
    presentation: NavigationSyncPresentation
  ) async {
    guard !Task.isCancelled else { return }
    if presentation == .catchUp {
      connection(for: serverId).navigationSync.beginCatchUp()
    }
    stopEventSync(for: serverId)

    let requestedAt = Date()
    guard let snapshot = await navigationSnapshot(serverId: serverId, client: client) else { return }
    guard !Task.isCancelled else { return }
    if let navigationStore {
      guard await navigationStore.replace(snapshot, machineId: serverId, requestedAt: requestedAt) else { return }
    }
    guard !Task.isCancelled else { return }

    startEventSync(serverId: serverId, client: client, since: snapshot.eventCursor)
    pluginSubscriptionsRevision += 1
    notifySessionStatesChanged(serverId: serverId)
    markNavigationCurrent(serverId: serverId)
  }

  private func navigationSnapshot(
    serverId: String, client: any CodevisorServerClienting
  ) async -> ServerNavigationSnapshot? {
    do {
      return try await client.navigationSnapshot()
    } catch {
      navigationSnapshotFailed(error, serverId: serverId)
      return nil
    }
  }

  private func notifySessionStatesChanged(
    serverId: String,
    where isIncluded: (ChatSession) -> Bool = { _ in true }
  ) {
    for session in projectList.sessions where session.serverId == serverId && isIncluded(session) {
      onSessionStateChanged?(session, nil)
    }
  }

  private func markNavigationCurrent(serverId: String) {
    connection(for: serverId).navigationSync.markCurrent()
    navigationStore?.executor.resume(machineId: serverId)
  }
}
