import CodevisorClient
import Foundation

public struct SandboxAgentInSetup: Equatable, Identifiable, Sendable {
  public enum Phase: Equatable, Sendable {
    case running(step: String)
    case failed(reason: String?)
  }

  public let id: UUID
  public let sandboxId: String
  public let title: String
  public let harnessId: String
  public let phase: Phase
  let parentId: UUID
  let machineId: String?
  let isCloudSandbox: Bool
  let createdAt: String

  init?(_ sandbox: ServerSandbox) {
    guard let agent = sandbox.agent, sandbox.agentId == nil, let id = UUID(uuidString: sandbox.id),
      let parentId = agent.createdByAgentId.flatMap(UUID.init(uuidString:)), let phase = Self.phase(of: sandbox)
    else { return nil }

    self.id = id
    sandboxId = sandbox.id
    title = agent.title
    harnessId = agent.harness
    self.phase = phase
    self.parentId = parentId
    machineId = sandbox.deviceId.map { CodevisorMachine.cloudIdPrefix + $0 }
    isCloudSandbox = sandbox.createdOn == CloudSandboxClient.ownerDeviceId
    createdAt = sandbox.createdAt ?? ""
  }

  public var hasFailed: Bool {
    if case .failed = phase { return true }
    return false
  }

  public var detail: String? {
    switch phase {
    case let .running(step): step
    case let .failed(reason): reason
    }
  }

  private static func phase(of sandbox: ServerSandbox) -> Phase? {
    switch sandbox.resolvedState {
    case .creating, .bootstrapping, .syncing, .cloning: .running(step: step(of: sandbox))
    case .ready: .running(step: steps(for: sandbox).title(.agent))
    case .failed: .failed(reason: sandbox.error)
    case .destroying, .archived, .unknown: nil
    }
  }

  private static func step(of sandbox: ServerSandbox) -> String {
    let current = sandbox.steps?.last { $0.endedAt == nil } ?? sandbox.steps?.last
    let stage = current.flatMap { SandboxSetupStage(rawValue: $0.stage) } ?? .create
    return steps(for: sandbox).title(stage)
  }

  private static func steps(for sandbox: ServerSandbox) -> SandboxSetupSteps {
    SandboxSetupSteps(
      target: SandboxTarget(
        profileId: sandbox.profileId ?? "", profileName: sandbox.profileName ?? "", vendorId: sandbox.vendor,
        machineNoun: "sandbox"),
      clonedProjectName: sandbox.projectName)
  }
}
