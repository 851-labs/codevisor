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
    sandboxTarget?.unavailableMessage(sandboxTargetAvailability)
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
    guard let wanted, !wanted.target.waitsForSend, sandboxTargetAvailability == .available,
      let client = sandboxClient(for: wanted.target)
    else { return }
    sandboxPrewarm = SandboxPrewarm(key: wanted, project: project, harnessId: selectedHarnessId, client: client)
  }

  func sandboxClient(for target: SandboxTarget) -> (any SandboxClienting)? {
    target.creator(machines: machines, composer: serverClient)
  }

  var sandboxRunsInCloud: Bool {
    sandboxTarget?.runsInCloud == true && machines?.cloudProvider?.sandboxClient != nil
  }

  public var sandboxSignInPlan: ProjectMachineSetup.Plan? {
    guard let sandboxTarget, let repoUrl = project.repoUrl, let machines else { return nil }
    let host = sandboxTarget.hostMachineId.flatMap { machines.machineId(forServerId: $0) } ?? project.serverId
    return ProjectMachineSetup.Plan(
      projectName: project.name,
      repoUrl: repoUrl,
      targetServerId: host,
      targetMachineName: machines.machine(for: host)?.name ?? "this machine",
      sandboxName: sandboxTarget.profileName
    )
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
    guard let target, !project.lacksFolder else { return nil }
    return SandboxPrewarm.Key(
      target: target, projectId: project.id, releaseChannel: machines?.serverUpdateChannel ?? .stable)
  }
}
