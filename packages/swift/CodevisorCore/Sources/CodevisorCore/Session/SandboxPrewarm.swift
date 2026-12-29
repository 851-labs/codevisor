import CodevisorClient
import Foundation

@MainActor
final class SandboxPrewarm {
  struct Key: Equatable {
    let target: SandboxTarget
    let projectId: UUID
    let releaseChannel: ServerUpdateChannel
  }

  let key: Key
  let machineId: String
  let client: any SandboxClienting
  private(set) var creationFailed = false
  private var creation: Task<Result<Void, any Error>, Never>?
  private var follow: Task<Void, Never>?
  private var choice: Task<Void, Never>?
  private var harnessId: String?
  private var buffered: [SandboxSetupLogLine] = []
  private weak var tracker: SandboxSetupTracker?
  private static let bufferLimit = 2000

  init(key: Key, project: Project, harnessId: String?, client: any SandboxClienting) {
    self.key = key
    self.client = client
    self.harnessId = harnessId
    machineId = UUID().uuidString.lowercased()
    if let machine = client as? any CodevisorServerClienting {
      let log = SandboxSetupLogLine.liveLog(machine, machineId: machineId)
      follow = Task { [weak self] in
        for await line in log { self?.receive(line) }
      }
    }
    let request = ServerSandboxRequest(
      id: machineId, profileId: key.target.profileId, projectId: key.projectId,
      projectName: project.name.isEmpty ? nil : project.name, repoUrl: project.repoUrl,
      workspaceId: nil, harnessId: harnessId,
      releaseChannel: key.releaseChannel)
    creation = Task { [weak self] in
      let result = await Self.create(request, client: client)
      if case .failure = result { self?.creationFailed = true }
      return result
    }
  }

  func created() async throws {
    try await creation?.value.get()
  }

  func choose(_ harnessId: String?) {
    guard let harnessId, harnessId != self.harnessId else { return }

    self.harnessId = harnessId
    let previous = choice
    let creation = creation
    let client = client
    let machineId = machineId
    choice = Task {
      await previous?.value
      guard case .success = await creation?.value else { return }
      try? await client.chooseSandboxHarness(id: machineId, harnessId: harnessId)
    }
  }

  func attach(_ tracker: SandboxSetupTracker) {
    self.tracker = tracker
    buffered.forEach(tracker.append)
    buffered = []
  }

  func finish() {
    follow?.cancel()
  }

  func abandon() {
    finish()
    let creation = creation
    let client = client
    let machineId = machineId
    Task {
      _ = await creation?.value
      try? await client.destroySandbox(id: machineId)
    }
  }

  private func receive(_ line: SandboxSetupLogLine) {
    if let tracker {
      tracker.append(line)
      return
    }
    buffered.append(line)
    if buffered.count > Self.bufferLimit { buffered.removeFirst(buffered.count - Self.bufferLimit) }
  }

  private static func create(
    _ request: ServerSandboxRequest,
    client: any SandboxClienting
  ) async -> Result<Void, any Error> {
    do {
      _ = try await client.createSandbox(request)
      return .success(())
    } catch {
      return .failure(error)
    }
  }
}
