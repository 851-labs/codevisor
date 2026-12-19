import CodevisorClient
import Foundation
import Observation

@MainActor
@Observable
final class BotSandboxLaunch {
  private enum State {
    case idle
    case starting(Task<String, Error>)
    case creating(String)
    case claiming(Bot)
  }

  private let machines: MachineController
  private let target: SandboxTarget
  private let owner: any SandboxClienting
  private let id = UUID().uuidString.lowercased()
  private var state = State.idle
  private var startupDetail: String?

  init(machines: MachineController, composerId: String, target: SandboxTarget) throws {
    guard let owner = target.creator(machines: machines, composer: machines.client(for: composerId)) else {
      throw SandboxSetupError(message: target.unreachableHostMessage)
    }

    self.machines = machines
    self.target = target
    self.owner = owner
  }

  var canCancel: Bool {
    if case .starting = state { return true }
    return false
  }

  var pendingBot: Bot? {
    if case let .claiming(bot) = state { return bot }
    return nil
  }

  var status: String {
    switch state {
    case .idle, .starting: startupDetail ?? "Starting a new \(target.machineNoun) for this bot…"
    case .creating: "Setting up the bot on \(target.profileName)…"
    case .claiming: "Linking the bot’s workspace…"
    }
  }

  func cancel() {
    if case let .starting(task) = state { task.cancel() }
  }

  func run(
    name: String, botId: UUID, agent: ComposerSelectionIntent,
    create: (String) async throws -> Bot
  ) async throws -> Bot {
    let task = Task { try await start(name: name, agent: agent) }
    state = .starting(task)
    do {
      let destination = try await task.value
      if task.isCancelled { throw CancellationError() }
      state = .creating(destination)
      state = .claiming(try await create(destination))
    } catch {
      await recoverOrDiscard(botId: botId)
      guard pendingBot != nil else { throw error }
      throw SandboxSetupError(message: "The bot was created. Retry to link its workspace. \(serverErrorMessage(error))")
    }
    return try await claim()
  }

  func claim() async throws -> Bot {
    guard let bot = pendingBot else { throw CodevisorServerClientError.invalidResponse }
    do {
      _ = try await owner.claimSandboxWorkspace(id: id, workspaceId: bot.workspaceId)
      return bot
    } catch {
      throw SandboxSetupError(message: "The bot was created. Retry to link its workspace. \(serverErrorMessage(error))")
    }
  }

  private func recoverOrDiscard(botId: UUID) async {
    if case let .creating(destination) = state {
      let client = machines.client(for: destination)
      guard let records = try? await client.listBots() else { return }
      if let record = records.first(where: { UUID(uuidString: $0.id) == botId }),
        let bot = Bot(serverId: destination, record: record)
      {
        state = .claiming(bot)
        return
      }
    }
    try? await owner.destroySandbox(id: id)
  }

  private func start(name: String, agent: ComposerSelectionIntent) async throws -> String {
    let request = ServerSandboxRequest(
      id: id, profileId: target.id, projectId: UUID(), projectName: name,
      workspaceId: nil, harnessId: agent.harnessId, releaseChannel: machines.serverUpdateChannel)
    _ = try await owner.createSandbox(request)
    let startup = SandboxStartup(target: target, tracker: nil)
    let sandbox = try await startup.awaitSandbox(id, client: owner)
    guard let deviceId = sandbox.deviceId else {
      throw SandboxSetupError(message: "The sandbox didn’t report its device ID.")
    }

    let destination = CodevisorMachine.cloudIdPrefix + deviceId
    startupDetail = "Connecting to \(target.profileName)…"
    try await startup.waitUntilReachable(destination, machines: machines)
    guard machines.isSandbox(destination) else {
      throw SandboxSetupError(message: "Couldn’t verify the new sandbox.")
    }

    let client = machines.client(for: destination)
    let capability = try await startup.readyAgent(agent.harnessId, client: client, cwd: "") { detail in
      startupDetail = detail
    }
    guard agent.canCarry(to: capability) else {
      throw SandboxSetupError(message: "The selected model isn’t available on \(target.profileName).")
    }
    return destination
  }
}
