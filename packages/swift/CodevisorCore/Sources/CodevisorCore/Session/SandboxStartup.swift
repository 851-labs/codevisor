import CodevisorClient
import Foundation

struct SandboxSetupError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

@MainActor
struct SandboxStartup {
  let target: SandboxTarget
  let tracker: SandboxSetupTracker?
  static let agentStallLimit = Duration.seconds(180)
  private static let agentWaitLimit = Duration.seconds(30 * 60)

  func awaitSandbox(
    _ id: String,
    client: any SandboxClienting
  ) async throws -> ServerSandbox {
    let deadline = ContinuousClock.now + .seconds(30 * 60)
    while true {
      try Task.checkCancellation()
      let machine = try await sandbox(id, client: client)
      if let failure = Self.sandboxFailure(machine) {
        throw SandboxSetupError(message: failure)
      }
      tracker?.apply(machine)
      if machine.resolvedState == .ready { return machine }
      if machine.resolvedState != .cloning, ContinuousClock.now >= deadline {
        throw SandboxSetupError(message: "The \(target.machineNoun) took too long to start")
      }
      try await Task.sleep(for: .seconds(1))
    }
  }

  func sandbox(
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
    case .archived: "The sandbox was archived"
    case .destroying: "The sandbox is being destroyed"
    default: nil
    }
  }

  func waitUntilReachable(
    _ machineId: String,
    machines: MachineController,
    deadline: ContinuousClock.Instant = .now + .seconds(180)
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

  func readyAgent(
    _ harnessId: String,
    client: (any CodevisorServerClienting)?,
    cwd: String,
    onWait: (String) -> Void = { _ in }
  ) async throws -> ServerHarnessCapability {
    let giveUp = ContinuousClock.now + Self.agentWaitLimit
    var stalledAt = ContinuousClock.now + Self.agentStallLimit
    var lastDetail: String?
    while true {
      let probe = await agentProbe(harnessId, serverClient: client, capabilityCwd: cwd)
      if case let .ready(capability) = probe { return capability }
      if case .installing = probe { stalledAt = ContinuousClock.now + Self.agentStallLimit }
      guard ContinuousClock.now < min(stalledAt, giveUp) else {
        let reason = probe.detail.map { " \($0)." } ?? ""
        throw SandboxSetupError(message: "The agent took too long to start on the \(target.machineNoun).\(reason)")
      }
      if let detail = probe.detail, detail != lastDetail {
        tracker?.note(detail, in: .agent)
        onWait(detail)
        lastDetail = detail
      }
      try await Task.sleep(for: .seconds(1))
    }
  }

  private func agentProbe(
    _ harnessId: String, serverClient: (any CodevisorServerClienting)?, capabilityCwd: String
  ) async -> SandboxAgentProbe {
    guard let serverClient,
      let response = try? await serverClient.capabilities(cwd: capabilityCwd, harnessId: harnessId),
      let capability = response.harnesses.first(where: { $0.harness.id == harnessId })
    else { return .waiting("Waiting for the agent list") }
    if capability.harness.isReady, capability.harness.auth?.isSatisfied == false {
      return .waiting("Waiting for \(capability.harness.name) to sign in on \(target.profileName)")
    }
    return SandboxAgentProbe(capability)
  }
}
