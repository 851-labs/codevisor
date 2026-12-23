import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Upgrading past paused cloud sandboxes")
struct SandboxArchiveMigrationTests {
  @Test("Cloud restores a managed workspace without asking the app to open or share the package")
  func managedRecovery() async throws {
    let cloud = FakeCloudProvider()
    let calls = ArchiveChecks()
    let record = """
      {"id":"one","name":"App","state":"archived","provider":"daytona","profileId":"profile",
       "projectId":"project","cloudRecovery":true}
      """
    let sandbox = try JSONDecoder().decode(ServerSandbox.self, from: Data(record.utf8))
    cloud.sandboxClient = CloudSandboxClient { method, path, body in
      await calls.record(method: method, path: path, body: body)
      return (Data(record.utf8), 201)
    }
    let archives = CloudArchivedSandboxes()
    archives.connect(to: { cloud }, machineHolds: { _ in false }, machineOf: { _ in "" }, publish: { _ in })
    await archives.restore(sandbox)
    #expect(archives.errorMessage == nil)
    #expect(await calls.requests == ["POST /api/sandboxes"])
    #expect(await calls.body?["restoreFrom"] == sandbox.id)
  }

  @Test("Only the paused cloud device with a matching saved archive gets a check, even before navigation loads")
  func archivedWorkspace() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let cache = try fixture.makeCache()
    let project = Project.fromFolder(URL(fileURLWithPath: "/src/app"), serverId: "cloud:box")
    var workspace = Workspace(
      id: UUID(), name: "Done", hasCustomName: true, rootDirectory: nil, serverId: project.serverId,
      projectId: project.id, centerTabs: [.placeholder()], createdAt: Date(), isArchived: true, isServerSynced: true)
    let archivedId = workspace.id.uuidString.lowercased()
    cache.recordNavigation(.fixture(projects: [project], workspaces: [workspace]), machineId: "cloud:box")
    workspace.isArchived = false
    cache.recordNavigation(.fixture(projects: [project], workspaces: [workspace]), machineId: "cloud:active")
    await cache.flush()

    let cloud = FakeCloudProvider()
    let calls = ArchiveChecks()
    cloud.sandboxClient = CloudSandboxClient { method, path, body in
      if method == "GET", path == "/api/sandboxes" {
        let records = """
          [
            {"id":"one","deviceId":"box","workspaceId":"\(archivedId)"},
            {"id":"two","deviceId":"box","workspaceId":"\(archivedId)","archiveMigration":{"state":"complete"}},
            {"id":"three","deviceId":"active","workspaceId":"\(archivedId)"},
            {"id":"four","deviceId":"box","workspaceId":"\(UUID().uuidString)"}
          ]
          """
        let entries = try JSONSerialization.jsonObject(with: Data(records.utf8)) as? [[String: Any]] ?? []
        let common = [
          "state": "ready", "power": "paused", "createdOn": "codevisor-cloud", "provider": "e2b", "name": "Box",
        ]
        return (try JSONSerialization.data(withJSONObject: entries.map { $0.merging(common) { old, _ in old } }), 200)
      }
      await calls.record(method: method, path: path, body: body)
      return (Data(), 204)
    }
    let archives = CloudArchivedSandboxes(cache: cache)
    archives.connect(to: { cloud }, machineHolds: { _ in false }, machineOf: { _ in "" }, publish: { _ in })
    await archives.refresh()
    #expect(await calls.requests == ["POST /api/sandboxes/one/archive-check"])
    #expect(await calls.body == ["deviceId": "box", "workspaceId": archivedId])
  }
}

private actor ArchiveChecks {
  var requests: [String] = []
  var body: [String: String]?

  func record(method: String, path: String, body: Data?) {
    requests.append("\(method) \(path)")
    self.body = body.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }
  }
}
