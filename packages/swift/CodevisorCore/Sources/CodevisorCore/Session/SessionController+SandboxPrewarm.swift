import CodevisorClient
import Foundation

extension SessionController {
  public var sandboxTargetAvailability: SandboxProfileAvailability? {
    guard !hasSentFirst, let sandboxTarget else { return nil }
    if sandboxPrewarm?.key.target == sandboxTarget { return .available }
    return machines?.sandboxProfiles.availability(of: sandboxTarget.profileId, for: project.serverId) ?? .available
  }

  public func presentedSandboxChoices(_ choices: [SandboxProfileChoice]) -> [SandboxProfileChoice] {
    choices.map { choice in
      guard choice.id == sandboxTarget?.profileId, let selected = sandboxTargetAvailability else { return choice }
      return SandboxProfileChoice(target: choice.target, availability: selected)
    }
  }

  public var sandboxUnavailableMessage: String? {
    if needsSandboxSelection {
      return machines?.sandboxProfiles.choices(for: project.serverId).isEmpty == true
        ? "Set up a sandbox to start a chat." : "Choose a sandbox to start a chat."
    }
    if let message = sandboxTarget?.unavailableMessage(sandboxTargetAvailability) { return message }
    guard needsSandboxSignIn else { return nil }
    if case .failed = machines?.sandboxSignIns.state { return "Couldn’t load sandbox sign-ins." }
    return "Add an agent sign-in in Sandbox Settings to start a chat."
  }

  private var needsSandboxSelection: Bool {
    guard !hasSentFirst, serverSession == nil, let machines, machines.requiresCloudSandbox else { return false }
    return !sandboxRunsInCloud
  }

  public var usesSandboxSignIns: Bool {
    guard !hasSentFirst, serverSession == nil, let machines else { return false }
    return machines.requiresCloudSandbox || (sandboxRunsInCloud && harnesses.isEmpty)
  }

  public var sandboxHarnessId: String? {
    guard usesSandboxSignIns, let signIns = machines?.sandboxSignIns.selected else { return selectedHarnessId }
    return signIns.first { $0.harnessId == selectedHarnessId }?.harnessId ?? signIns.first?.harnessId
  }

  private var needsSandboxSignIn: Bool {
    usesSandboxSignIns && sandboxHarnessId == nil
  }

  var needsSandboxSetup: Bool { needsSandboxSelection || needsSandboxSignIn }

  public var initialSandboxTarget: SandboxTarget? {
    guard !hasSentFirst, !isSubmitting, sandboxTarget == nil, let machines else { return nil }
    let choices = machines.sandboxProfiles.choices(for: project.serverId)
    if let remembered = composerDefaults?.lastNewWorkspaceSandboxProfileId,
      let choice = choices.first(where: { $0.id == remembered })
    {
      return choice.target
    }
    guard machines.requiresCloudSandbox, choices.count == 1, let target = choices.first?.target,
      target.runsInCloud
    else { return nil }
    return target
  }

  public var isSandboxTargetFull: Bool {
    if case .full = sandboxTargetAvailability { return true }
    return false
  }

  public func refreshSandboxPrewarm() {
    guard !hasSentFirst, !showsNewChatAfterSetupFailure else { return }
    let wanted = prewarmKey(for: sandboxTarget)
    guard sandboxPrewarm?.key != wanted else { return }

    abandonSandboxPrewarm()
    guard let wanted, !wanted.target.waitsForSend, !needsSandboxSetup, sandboxTargetAvailability == .available,
      let client = sandboxClient(for: wanted.target)
    else { return }
    sandboxPrewarm = SandboxPrewarm(key: wanted, project: project, harnessId: sandboxHarnessId, client: client)
  }

  func sandboxClient(for target: SandboxTarget) -> (any SandboxClienting)? {
    target.creator(machines: machines, composer: serverClient)
  }

  var sandboxRunsInCloud: Bool {
    sandboxTarget?.runsInCloud == true && machines?.cloudProvider?.sandboxClient != nil
  }

  public var sandboxSignInPlan: ProjectMachineSetup.Plan? {
    guard let sandboxTarget, !sandboxRunsInCloud, let repoUrl = project.repoUrl, let machines else { return nil }
    let host = sandboxTarget.hostMachineId.flatMap { machines.machineId(forServerId: $0) } ?? project.serverId
    return ProjectMachineSetup.Plan(
      projectName: project.name,
      repoUrl: repoUrl,
      targetServerId: host,
      targetMachineName: machines.machine(for: host)?.name ?? "this machine",
      sandboxName: sandboxTarget.profileName
    )
  }

  public func stageSandboxProject(_ group: ProjectGroup?) -> Bool {
    sandboxProject = sandboxRunsInCloud ? group?.members.first { $0.repoUrl != nil } : nil
    return sandboxProject != nil
  }

  public func abandonSandboxPrewarm() {
    sandboxPrewarm?.abandon()
    sandboxPrewarm = nil
  }

  func takeSandboxPrewarm(
    for target: SandboxTarget,
    client: any SandboxClienting
  ) -> SandboxPrewarm? {
    guard let key = prewarmKey(for: target) else { return nil }
    if let prewarm = sandboxPrewarm, prewarm.key == key, !prewarm.creationFailed {
      sandboxPrewarm = nil
      return prewarm
    }
    abandonSandboxPrewarm()
    return SandboxPrewarm(key: key, project: project, harnessId: selectedHarnessId, client: client)
  }

  private func prewarmKey(for target: SandboxTarget?) -> SandboxPrewarm.Key? {
    guard let target, !project.isRunTargetPlaceholder else { return nil }
    guard !project.awaitsScratchFolder || sandboxRunsInCloud else { return nil }
    return SandboxPrewarm.Key(
      target: target, projectId: project.id, releaseChannel: machines?.serverUpdateChannel ?? .stable)
  }
}
