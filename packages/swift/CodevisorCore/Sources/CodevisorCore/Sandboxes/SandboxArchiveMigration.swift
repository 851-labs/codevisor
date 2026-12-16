import CodevisorClient
import Foundation

struct SandboxArchiveMigration: Sendable {
  let cache: ClientCache

  @concurrent
  func run(_ sandboxes: [ServerSandbox], client: CloudSandboxClient) async {
    for sandbox in sandboxes {
      guard !Task.isCancelled else { return }
      guard sandbox.createdOn == CloudSandboxClient.ownerDeviceId, sandbox.archiveMigration == nil,
        sandbox.resolvedState == .ready, sandbox.power == "paused", sandbox.destroyWaitsForDevice != true,
        let deviceId = sandbox.deviceId, let workspaceId = sandbox.workspaceId.flatMap(UUID.init(uuidString:))
      else { continue }

      do {
        guard try hasArchivedWorkspace(workspaceId, on: deviceId) else { continue }
        try await client.requestArchiveCheck(id: sandbox.id, deviceId: deviceId, workspaceId: workspaceId)
      } catch {
        Log.sync.error("Could not queue a sandbox archive check: \(error.localizedDescription, privacy: .public)")
      }
    }
  }

  private func hasArchivedWorkspace(_ id: UUID, on deviceId: String) throws -> Bool {
    let query = "SELECT 1 FROM cache_workspaces WHERE machine_id = ? AND id = ? AND is_archived = 1"
    let machineId = CodevisorMachine.cloudIdPrefix + deviceId
    return try !cache.database.queryRows(query, bindings: [.text(machineId), .text(id.uuidString)]) { _ in true }
      .isEmpty
  }
}
