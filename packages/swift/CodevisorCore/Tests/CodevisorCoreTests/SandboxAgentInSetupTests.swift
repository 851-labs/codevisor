import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Agents whose sandbox is still being set up")
struct SandboxAgentInSetupTests {
  private let parent = ChatSession(projectId: UUID(), serverId: "mac", title: "Parent")

  private let sandboxId = UUID().uuidString

  private func profiles(state: String, _ changes: [String: Any] = [:]) async throws -> SandboxMachineProfiles {
    let profiles = SandboxMachineProfiles()
    await profiles.load(from: [try owner("mac", state: state, changes)])
    return profiles
  }

  private func owner(_ deviceId: String, state: String, _ changes: [String: Any] = [:]) throws -> SandboxOwner {
    let sandbox: [String: Any] = [
      "id": sandboxId, "provider": "daytona", "name": "Fix the tests", "state": state, "deviceId": "box",
      "projectName": "widget", "createdAt": "2026-12-31T10:00:00.000Z",
      "steps": [
        ["stage": "create", "startedAt": "2026-12-31T10:00:00.000Z", "endedAt": "2026-12-31T10:00:05.000Z"],
        ["stage": "clone", "startedAt": "2026-12-31T10:00:05.000Z"],
      ],
      "agent": agent(createdBy: parent.id),
    ]
    let answer = try JSONSerialization.data(withJSONObject: [sandbox.merging(changes) { $1 }])
    let client = CloudSandboxClient { _, path, _ in path == "/api/sandboxes" ? (answer, 200) : (Data(), 404) }
    return SandboxOwner(deviceId: deviceId, client: client)
  }

  private func agent(createdBy creator: UUID?) -> [String: Any] {
    var agent = ["title": "Fix the tests", "harness": "opencode"]
    agent["createdByAgentId"] = creator?.uuidString.lowercased()
    return agent
  }

  @Test("The chat that asked for the agent shows its title and the step the sandbox is at")
  func showsTheStep() async throws {
    let agents = try await profiles(state: "cloning").agentsInSetup(for: parent, besides: [])

    #expect(agents.map(\.title) == ["Fix the tests"])
    #expect(agents.map(\.harnessId) == ["opencode"])
    #expect(agents.map(\.phase) == [.running(step: "Cloning widget")])
  }

  @Test("A ready sandbox is still preparing its agent until that agent exists")
  func readyWithoutAgent() async throws {
    let agents = try await profiles(state: "ready").agentsInSetup(for: parent, besides: [])

    #expect(agents.map(\.phase) == [.running(step: "Preparing the agent")])
  }

  @Test("A sandbox that could not be set up says why")
  func showsTheFailure() async throws {
    let agents = try await profiles(state: "failed", ["error": "No free machines"])
      .agentsInSetup(for: parent, besides: [])

    #expect(agents.map(\.phase) == [.failed(reason: "No free machines")])
  }

  @Test("Once the agent runs on its sandbox, only the agent itself is listed")
  func agentTakesOver() async throws {
    let child = ChatSession(projectId: UUID(), serverId: "cloud:box", title: "Fix the tests")

    #expect(try await profiles(state: "ready").agentsInSetup(for: parent, besides: [child]).isEmpty)
    #expect(
      try await profiles(state: "ready", ["agentId": child.id.uuidString])
        .agentsInSetup(for: parent, besides: []).isEmpty)
  }

  @Test("A cloud sandbox a Mac lists too is shown once, the way the cloud reports it")
  func cloudSandboxListedTwice() async throws {
    let createdOnCloud = ["createdOn": CloudSandboxClient.ownerDeviceId]
    let profiles = SandboxMachineProfiles()
    await profiles.load(from: [
      try owner("mac", state: "creating", createdOnCloud),
      try owner(CloudSandboxClient.ownerDeviceId, state: "cloning", createdOnCloud),
    ])

    #expect(profiles.agentsInSetup(for: parent, besides: []).map(\.phase) == [.running(step: "Cloning widget")])

    await profiles.load(from: [
      try owner(CloudSandboxClient.ownerDeviceId, state: "ready", ["agentId": UUID().uuidString])
    ])

    #expect(profiles.agentsInSetup(for: parent, besides: []).isEmpty)
  }

  @Test("Another chat, a standalone agent, and a sandbox being removed show nothing")
  func belongsToItsCreatorOnly() async throws {
    let other = ChatSession(projectId: UUID(), serverId: "mac", title: "Other")

    #expect(try await profiles(state: "cloning").agentsInSetup(for: other, besides: []).isEmpty)
    #expect(
      try await profiles(state: "cloning", ["agent": agent(createdBy: nil)])
        .agentsInSetup(for: parent, besides: []).isEmpty)
    #expect(try await profiles(state: "destroying").agentsInSetup(for: parent, besides: []).isEmpty)
  }
}
