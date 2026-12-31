import CodevisorClient
import Foundation

public enum SandboxSetupStage: String, CaseIterable, Sendable {
  case tart
  case container
  case image
  case create
  case boot
  case install
  case signIn
  case sync
  case clone
  case connect
  case agent

  static let appStages: [SandboxSetupStage] = [.connect, .agent]
}

public enum SandboxSetupUpdate: Equatable, Sendable {
  case begin(SandboxSetupStage, startedAt: Date)
  case succeed(SandboxSetupStage, durationMs: Double)
}

public struct SandboxSetupSteps: Sendable {
  public let target: SandboxTarget
  public let clonedProjectName: String?
  public var agentName: String

  public init(target: SandboxTarget, clonedProjectName: String?, agentName: String = "the agent") {
    self.target = target
    self.clonedProjectName = clonedProjectName
    self.agentName = agentName
  }

  public static let phaseIdPrefix = "sandbox-"

  public static func phaseId(_ stage: SandboxSetupStage) -> String {
    "\(phaseIdPrefix)\(stage.rawValue)"
  }

  public static func updates(
    steps: [ServerSandboxSetupStep],
    begun: Set<SandboxSetupStage>,
    finished: Set<SandboxSetupStage>
  ) -> [SandboxSetupUpdate] {
    steps.flatMap { step -> [SandboxSetupUpdate] in
      guard let stage = SandboxSetupStage(rawValue: step.stage), let startedAt = date(step.startedAt)
      else { return [] }
      var updates: [SandboxSetupUpdate] = []
      if !begun.contains(stage) { updates.append(.begin(stage, startedAt: startedAt)) }
      if !finished.contains(stage), let endedAt = step.endedAt.flatMap(date) {
        updates.append(.succeed(stage, durationMs: endedAt.timeIntervalSince(startedAt) * 1000))
      }
      return updates
    }
  }

  public static func upcoming(plan: [String]?, begun: Set<SandboxSetupStage>) -> [SandboxSetupStage] {
    let planned = (plan ?? []).compactMap(SandboxSetupStage.init(rawValue:)) + SandboxSetupStage.appStages
    return planned.filter { !begun.contains($0) }
  }

  public func phase(
    _ stage: SandboxSetupStage,
    startedAt: Date = Date(),
    isPending: Bool = false
  ) -> SessionSetupPhase {
    let titles = titles(for: stage)
    return SessionSetupPhase(
      id: Self.phaseId(stage),
      activeTitle: titles.active,
      completedTitle: titles.completed,
      failedTitle: titles.failed,
      upcomingTitle: titles.upcoming,
      startedAt: startedAt,
      isPending: isPending
    )
  }

  public func status(_ stage: SandboxSetupStage) -> String {
    "\(title(stage))…"
  }

  func title(_ stage: SandboxSetupStage) -> String {
    titles(for: stage).active
  }

  private typealias Titles = (active: String, completed: String, failed: String, upcoming: String)

  private func titles(for stage: SandboxSetupStage) -> Titles {
    switch stage {
    case .tart: titled("Installing", "Installed", "install", "Tart")
    case .container: titled("Installing", "Installed", "install", "Apple's container tool")
    case .image where target.vendorId == "apple-container": titled("Building", "Built", "build", "the Linux image")
    case .image: titled("Setting up", "Set up", "set up", "macOS")
    case .create: titled("Creating", "Created", "create", target.machineNoun)
    case .boot: titled("Booting", "Booted", "boot", target.machineNoun)
    case .install: titled("Installing", "Installed", "install", "Codevisor")
    case .signIn: titled("Signing in to", "Signed in to", "sign in to", "Codevisor")
    case .sync: titled("Syncing", "Synced", "sync", "your setup")
    case .clone: cloneTitles
    case .connect: titled("Connecting to", "Connected to", "connect to", target.machineNoun)
    case .agent: titled("Preparing", "Prepared", "prepare", agentName)
    }
  }

  private var cloneTitles: Titles {
    guard let clonedProjectName else { return titled("Preparing", "Prepared", "prepare", "the folder") }
    return titled("Cloning", "Cloned", "clone", clonedProjectName)
  }

  private func titled(_ active: String, _ completed: String, _ verb: String, _ object: String) -> Titles {
    (
      "\(active) \(object)", "\(completed) \(object)", "Could not \(verb) \(object)",
      "\(verb.prefix(1).uppercased())\(verb.dropFirst()) \(object)"
    )
  }

  private static func date(_ text: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
  }
}
