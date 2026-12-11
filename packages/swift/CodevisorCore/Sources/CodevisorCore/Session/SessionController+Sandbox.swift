import ACPKit
import Foundation

struct SandboxSetupError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

private struct SandboxOrigin {
  let project: Project
  let client: (any CodevisorServerClienting)?
  let target: SandboxTarget
}

extension SessionController {
  private static let agentStallLimit = Duration.seconds(180)
  private static let agentWaitLimit = Duration.seconds(30 * 60)
  private static let signInSettleLimit = Duration.seconds(30)

  func createRequestedSandbox(showsSetupPhases: Bool) async -> String? {
    guard let sandboxTarget else { return nil }
    return await startSandbox(sandboxTarget, showsSetupPhases: showsSetupPhases)
  }

  private func startSandbox(_ target: SandboxTarget, showsSetupPhases: Bool) async -> String? {
    guard let creator = sandboxClient(for: target) else {
      return unreachableHostMessage(for: target)
    }
    guard let prewarm = takeSandboxPrewarm(for: target, client: creator) else {
      return "Choose a project to run on a \(target.machineNoun)."
    }
    let origin = SandboxOrigin(project: project, client: serverClient, target: target)
    let tracker = SandboxSetupTracker(
      controller: self, steps: sandboxSteps(for: target), showsPhases: showsSetupPhases)
    status = .connecting(tracker.steps.status(.create))
    isStartingSandbox = true
    defer {
      isStartingSandbox = false
      prewarm.finish()
    }
    let client = prewarm.client
    do {
      try await prewarm.created()
      tracker.apply(try await sandbox(prewarm.machineId, client: client))
      prewarm.attach(tracker)
      let ready = try await awaitSandbox(prewarm.machineId, client: client, tracker: tracker)
      try await adoptSandbox(try await claimWorkspace(ready, client: client), target: target, tracker: tracker)
      return nil
    } catch {
      let message = serverErrorMessage(error)
      tracker.failCurrent(message)
      try? await client.destroySandbox(id: prewarm.machineId)
      await leaveSandbox(for: origin)
      return message
    }
  }

  private func leaveSandbox(for origin: SandboxOrigin) async {
    guard sandboxTarget == nil, let client = origin.client else { return }

    handOff(to: origin.project, serverClient: client)
    sandboxTarget = origin.target
    await refreshHarnessCapabilities()
  }

  private func unreachableHostMessage(for target: SandboxTarget) -> String {
    guard target.hostMachineId != nil else {
      return "Sandboxes need the Codevisor server. Start it and try again."
    }
    return "The Mac that runs \(target.profileName) isn't connected. Open Codevisor there and try again."
  }

  private func claimWorkspace(
    _ machine: ServerSandbox,
    client: any SandboxClienting
  ) async throws -> ServerSandbox {
    guard machine.workspaceId == nil, let hostWorkspaceId else { return machine }
    return try await client.claimSandboxWorkspace(id: machine.id, workspaceId: hostWorkspaceId)
  }

  private func sandboxSteps(for target: SandboxTarget) -> SandboxSetupSteps {
    SandboxSetupSteps(
      target: target,
      clonedProjectName: project.repoUrl == nil ? nil : project.name,
      agentName: selectedHarness?.name ?? "the agent"
    )
  }

  private func awaitSandbox(
    _ id: String,
    client: any SandboxClienting,
    tracker: SandboxSetupTracker
  ) async throws -> ServerSandbox {
    let deadline = ContinuousClock.now + .seconds(30 * 60)
    while ContinuousClock.now < deadline {
      let machine = try await sandbox(id, client: client)
      if let failure = Self.sandboxFailure(machine) {
        tracker.failCurrent(failure)
        throw SandboxSetupError(message: failure)
      }
      tracker.apply(machine)
      if machine.resolvedState == .ready { return machine }
      try await Task.sleep(for: .seconds(1))
    }
    throw SandboxSetupError(message: "The \(tracker.steps.target.machineNoun) took too long to start")
  }

  private func sandbox(
    _ id: String,
    client: any SandboxClienting
  ) async throws -> ServerSandbox {
    guard let machine = try await client.sandboxes().first(where: { $0.id == id }) else {
      throw SandboxSetupError(message: "The sandbox was removed before it was ready")
    }
    return machine
  }

  private static func sandboxFailure(_ machine: ServerSandbox) -> String? {
    switch machine.resolvedState {
    case .failed: machine.error ?? "The sandbox could not be set up"
    case .destroying: "The sandbox is being destroyed"
    default: nil
    }
  }

  private func adoptSandbox(
    _ machine: ServerSandbox,
    target: SandboxTarget,
    tracker: SandboxSetupTracker
  ) async throws {
    tracker.begin(.connect)
    guard let deviceId = machine.deviceId, let remoteProjectId = machine.remoteProjectId, let machines else {
      throw SandboxSetupError(message: "The \(target.machineNoun) didn't report where its project is")
    }
    let (remote, client) = try await reachProject(
      remoteProjectId, on: CodevisorMachine.cloudIdPrefix + deviceId, machines: machines, target: target)
    tracker.succeed(.connect)
    let agent = currentComposerSelectionIntent()
    relocateSession(to: remote)
    sandboxTarget = nil
    tracker.begin(.agent)
    handOff(to: remote, serverClient: client)
    try await restoreAgent(agent, target: target, tracker: tracker)
    tracker.succeed(.agent)
  }

  private func restoreAgent(
    _ chosen: ComposerSelectionIntent?,
    target: SandboxTarget,
    tracker: SandboxSetupTracker
  ) async throws {
    let agent: ComposerSelectionIntent
    if let chosen { agent = chosen } else { agent = try await firstReadyAgent(target: target) }
    adoptHarnessCapability(try await readyAgent(agent.harnessId, target: target, tracker: tracker))
    clearAutomaticSelection()
    selectedHarnessId = agent.harnessId
    let values = carriedConfigValues(agent)
    pendingConfiguration.replaceValues(values, for: agent.harnessId)
    firstSendSelections.merge(values) { _, carried in carried }
  }

  private func readyAgent(
    _ harnessId: String,
    target: SandboxTarget,
    tracker: SandboxSetupTracker
  ) async throws -> ServerHarnessCapability {
    let giveUp = ContinuousClock.now + Self.agentWaitLimit
    var stalledAt = ContinuousClock.now + Self.agentStallLimit
    var lastDetail: String?
    while true {
      let probe = await agentProbe(harnessId)
      if case let .ready(capability) = probe { return capability }
      if case .installing = probe { stalledAt = ContinuousClock.now + Self.agentStallLimit }
      guard ContinuousClock.now < min(stalledAt, giveUp) else {
        throw SandboxSetupError(message: "The chosen agent isn't ready on the \(target.machineNoun)")
      }
      if let detail = probe.detail, detail != lastDetail {
        tracker.note(detail, in: .agent)
        lastDetail = detail
      }
      try await Task.sleep(for: .seconds(1))
    }
  }

  private func firstReadyAgent(target: SandboxTarget) async throws -> ComposerSelectionIntent {
    let started = ContinuousClock.now
    while true {
      let harnesses = (try? await serverClient?.capabilities(cwd: capabilityCwd))?.harnesses.map(\.harness) ?? []
      let settled = ContinuousClock.now - started > Self.signInSettleLimit
      if let harnessId = Self.sandboxAgent(among: harnesses, signInsSettled: settled) {
        return ComposerSelectionIntent(harnessId: harnessId, configValues: [:], modelValue: nil)
      }
      guard ContinuousClock.now - started < Self.agentStallLimit else {
        throw SandboxSetupError(message: "No agent is ready on the \(target.machineNoun)")
      }
      try await Task.sleep(for: .seconds(1))
    }
  }

  static func sandboxAgent(among harnesses: [ServerHarness], signInsSettled: Bool) -> String? {
    let ready = harnesses.filter { $0.enabled && $0.isReady }
    if let signedIn = ready.first(where: { $0.auth?.resolvedState == .authenticated }) { return signedIn.id }
    let stillChecking = ready.contains { $0.auth?.resolvedState == .checking }
    guard signInsSettled || !stillChecking else { return nil }
    return ready.first { $0.auth?.isSatisfied ?? true }?.id
  }

  private func agentProbe(_ harnessId: String) async -> SandboxAgentProbe {
    guard let serverClient,
      let response = try? await serverClient.capabilities(cwd: capabilityCwd, harnessId: harnessId),
      let capability = response.harnesses.first(where: { $0.harness.id == harnessId })
    else { return .waiting("Waiting for the agent list") }
    return SandboxAgentProbe(capability)
  }

  private func carriedConfigValues(_ agent: ComposerSelectionIntent) -> [String: String] {
    let options = configOptionsByHarness[agent.harnessId] ?? []
    var values = agent.compatibleConfigValues(in: options)
    guard let model = Self.modelOption(in: options) else { return values }
    let remembered = rememberedConfigSelections(forHarness: agent.harnessId, model: nil)[model.id]
    values[model.id] = Self.sandboxModel(chosen: agent.modelValue, remembered: remembered, offered: model)
    return values
  }

  static func sandboxModel(chosen: String?, remembered: String?, offered: SessionConfigOption) -> String? {
    [chosen, remembered, offered.currentValue].lazy.compactMap { $0 }.first { value in
      offered.options.contains { $0.value == value }
    }
  }

  private func reachProject(
    _ remoteProjectId: String,
    on machineId: String,
    machines: MachineController,
    target: SandboxTarget
  ) async throws -> (Project, any CodevisorServerClienting) {
    let deadline = ContinuousClock.now + .seconds(180)
    while true {
      try await waitUntilReachable(machineId, machines: machines, target: target, deadline: deadline)
      let client = machines.client(for: machineId)
      do {
        return (try await remoteProject(remoteProjectId, client: client, machineId: machineId), client)
      } catch let error as SandboxSetupError {
        throw error
      } catch {
        guard ContinuousClock.now < deadline else { throw error }
        await machines.cloudProvider?.refreshCloudMachines()
        try await Task.sleep(for: .seconds(1))
      }
    }
  }

  private func waitUntilReachable(
    _ machineId: String,
    machines: MachineController,
    target: SandboxTarget,
    deadline: ContinuousClock.Instant
  ) async throws {
    var attempt = 0
    while machines.availability(for: machineId) != .ready {
      guard ContinuousClock.now < deadline else {
        throw SandboxSetupError(message: "Couldn't connect to the \(target.machineNoun)")
      }
      await reachMachine(machineId, machines: machines, refreshesRoster: attempt % 5 == 0)
      attempt += 1
      guard machines.availability(for: machineId) != .ready else { return }
      try await Task.sleep(for: .seconds(1))
    }
  }

  private func reachMachine(_ machineId: String, machines: MachineController, refreshesRoster: Bool) async {
    if refreshesRoster { await machines.cloudProvider?.refreshCloudMachines() }
    guard machines.machine(for: machineId) != nil else { return }
    await machines.prepareMachine(machineId)
  }

  private func remoteProject(
    _ projectId: String,
    client: any CodevisorServerClienting,
    machineId: String
  ) async throws -> Project {
    let projects = try await client.listProjects()
    guard let match = projects.first(where: { $0.id.lowercased() == projectId.lowercased() }) else {
      throw SandboxSetupError(message: "The chat's folder isn't on the sandbox")
    }
    return try match.project(serverId: machineId)
  }

  private func relocateSession(to remote: Project) {
    guard let previous = serverSession else { return }
    var relocated = previous
    relocated.serverId = remote.serverId
    relocated.projectId = remote.id
    relocated.harnessId = ""
    serverSession = relocated
    onSandboxReady?(previous, relocated, remote)
  }
}
