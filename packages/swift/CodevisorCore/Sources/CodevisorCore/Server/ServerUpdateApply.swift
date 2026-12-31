import CodevisorClient
import Foundation

struct ServerUpdateApply {
  let info: @MainActor (Bool, ServerUpdateChannel) async throws -> ServerUpdateInfo
  let start: @MainActor (ServerUpdateChannel) async throws -> ServerUpdateApplied
  let cancelDrain: @MainActor () async -> Void

  static func runner(_ cloud: CloudSandboxClient, id: String, deviceId: String) -> ServerUpdateApply {
    ServerUpdateApply(
      info: { _, channel in try await cloud.runnerUpdateInfo(id: id, deviceId: deviceId, channel: channel) },
      start: { channel in try await cloud.applyRunnerUpdate(id: id, deviceId: deviceId, channel: channel) },
      cancelDrain: {}
    )
  }

  static func afterHarnesses(
    _ harnessIds: [String],
    client: any CodevisorServerClienting
  ) -> ServerUpdateApply {
    ServerUpdateApply(
      info: { refresh, channel in try await client.updateInfo(refresh: refresh, channel: channel) },
      start: { channel in
        if !harnessIds.isEmpty {
          do {
            let request = ServerUpdateRunRequest(harnessIds: harnessIds, serverChannel: channel)
            return try await client.startUpdateRun(request).server ?? declined
          } catch CodevisorServerClientError.httpStatus(let code, _) where code == 404 || code == 409 {}
        }
        return try await client.applyServerUpdate(channel: channel)
      },
      cancelDrain: { try? await client.cancelRestartDrain() }
    )
  }

  private static let declined = ServerUpdateApplied(accepted: false, targetVersion: nil)
}

extension ServerUpdateInfo {
  var activeUpdate: ServerUpdateApplied? {
    guard let report = lastApply, report.resolvedState == .draining || report.resolvedState == .installing else {
      return nil
    }
    return ServerUpdateApplied(
      accepted: true,
      targetVersion: report.targetVersion ?? latestVersion,
      targetBuildNumber: report.targetBuildNumber ?? latestBuildNumber,
      draining: report.resolvedState == .draining)
  }
}

extension ServerUpdateApplyState {
  var failureReason: String {
    guard let reason = message?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty else {
      return "The machine reported a failed install without a reason. Check its update logs."
    }
    return reason
  }
}
