import CodevisorClient
import Observation
import SwiftUI

@MainActor
@Observable
public final class WorkspaceInspectorMachineModel {
  private struct Sample {
    let serverId: String
    let stats: ServerMachineStats
    let latency: Double?
  }

  private static let refreshInterval: Duration = .seconds(3)
  private var sample: Sample?

  public init() {}

  public func stats(for serverId: String) -> ServerMachineStats? {
    sample?.serverId == serverId ? sample?.stats : nil
  }

  public func latency(for serverId: String) -> Double? {
    sample?.serverId == serverId ? sample?.latency : nil
  }

  public func poll(serverId: String, client: any CodevisorServerClienting) async {
    await refreshStats(serverId: serverId, client: client, animated: false)
    while await waitForNextRefresh() {
      await refreshStats(serverId: serverId, client: client, animated: true)
    }
  }

  private func refreshStats(serverId: String, client: any CodevisorServerClienting, animated: Bool) async {
    let milliseconds = await Self.measureLatency(client)
    let latest = try? await client.machineStats()
    guard !Task.isCancelled, let latest else { return }

    withTransaction(\.disablesAnimations, !animated) {
      sample = Sample(serverId: serverId, stats: latest, latency: milliseconds ?? latency(for: serverId))
    }
  }

  private func waitForNextRefresh() async -> Bool {
    (try? await Task.sleep(for: Self.refreshInterval)) != nil
  }

  @concurrent
  private nonisolated static func measureLatency(_ client: any CodevisorServerClienting) async -> Double? {
    let clock = ContinuousClock()
    let start = clock.now
    guard (try? await client.health()) != nil else { return nil }

    return start.duration(to: clock.now) / .milliseconds(1)
  }
}
