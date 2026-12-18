import ACPKit
import Foundation

private struct SandboxOrigin {
  let project: Project
  let client: (any CodevisorServerClienting)?
  let target: SandboxTarget
}

extension SessionController {
  private static let signInSettleLimit = Duration.seconds(30)

  func createRequestedSandbox(showsSetupPhases: Bool) async -> SessionPreparation? {
    guard let sandboxTarget else { return nil }
    return await startSandbox(sandboxTarget, showsSetupPhases: showsSetupPhases)
  }

  private func startSandbox(_ target: SandboxTarget, showsSetupPhases: Bool) async -> SessionPreparation? {
    guard let creator = sandboxClient(for: target) else {
      return .returnsToNewChat(target.unreachableHostMessage)
    }
    guard let prewarm = takeSandboxPrewarm(for: target, client: creator) else {
      return .returnsToNewChat("Choose a project to run on a \(target.machineNoun).")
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
      let startup = SandboxStartup(target: target, tracker: tracker)
      tracker.apply(try await startup.sandbox(prewarm.machineId, client: client))
      prewarm.attach(tracker)
      let ready = try await startup.awaitSandbox(prewarm.machineId, client: client)
      try await adoptSandbox(try await claimWorkspace(ready, client: client), target: target, tracker: tracker)
      return nil
    } catch {
      let message = serverErrorMessage(error)
      tracker.failCurrent(message)
      try? await client.destroySandbox(id: prewarm.machineId)
      await leaveSandbox(for: origin)
      if target.runsInCloud && !prewarm.creationFailed {
        return .failed(message, returnsToNewChat: false)
      }
      return .returnsToNewChat(message)
    }
  }

  private func leaveSandbox(for origin: SandboxOrigin) async {
    guard sandboxTarget == nil, let client = origin.client else { return }

    handOff(to: origin.project, serverClient: client)
    sandboxTarget = origin.target
    await refreshHarnessCapabilities()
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
    let startup = SandboxStartup(target: target, tracker: tracker)
    adoptHarnessCapability(try await startup.readyAgent(agent.harnessId, client: serverClient, cwd: capabilityCwd))
    clearAutomaticSelection()
    selectedHarnessId = agent.harnessId
    let values = carriedConfigValues(agent)
    pendingConfiguration.replaceValues(values, for: agent.harnessId)
    firstSendSelections.merge(values) { _, carried in carried }
  }

  private func firstReadyAgent(target: SandboxTarget) async throws -> ComposerSelectionIntent {
    let started = ContinuousClock.now
    while true {
      let harnesses = (try? await serverClient?.capabilities(cwd: capabilityCwd))?.harnesses.map(\.harness) ?? []
      let settled = ContinuousClock.now - started > Self.signInSettleLimit
      if let harnessId = Self.sandboxAgent(among: harnesses, signInsSettled: settled) {
        return ComposerSelectionIntent(harnessId: harnessId, configValues: [:], modelValue: nil)
      }
      guard ContinuousClock.now - started < SandboxStartup.agentStallLimit else {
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
    let startup = SandboxStartup(target: target, tracker: nil)
    let deadline = ContinuousClock.now + .seconds(180)
    while true {
      try await startup.waitUntilReachable(machineId, machines: machines, deadline: deadline)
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
    if let chatDrafts, let draft = chatDrafts[previous] {
      chatDrafts[relocated] = draft
      chatDrafts[previous] = nil
    }
    serverSession = relocated
    onSandboxReady?(previous, relocated, remote)
  }
}
