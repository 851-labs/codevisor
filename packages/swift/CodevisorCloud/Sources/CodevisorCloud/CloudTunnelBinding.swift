import CodevisorClient
import CodevisorNet
import Foundation

struct CloudTunnelBinding: Sendable {
  private static let closeGrace: Duration = .seconds(1)
  private static let bindTimeout: Duration = .seconds(3)

  let bind: @Sendable (NetEndpointConfig) async throws -> NetEndpointHandle
  let sleep: @Sendable (Duration) async -> Void

  func retire(_ previous: Task<NetEndpointHandle?, Never>) async {
    let result = await run(within: Self.closeGrace) {
      if let handle = await previous.value { await handle.close() }
      return .closed
    }
    if result == nil {
      Log.cloud.notice("Previous tunnel endpoint is still closing. Continuing recovery in parallel.")
    }
  }

  func open(_ config: NetEndpointConfig) async -> NetEndpointHandle? {
    let result = await run(within: Self.bindTimeout) {
      do {
        return .bound(try await bind(config))
      } catch {
        Log.cloud.error("Tunnel endpoint failed to bind: \(String(describing: error), privacy: .public)")
        return .failed
      }
    }
    guard let result else {
      Log.cloud.error("Tunnel endpoint bind timed out")
      return nil
    }
    guard case let .bound(handle) = result else { return nil }
    Log.cloud.notice("Tunnel endpoint up as \(handle.endpointId(), privacy: .public)")
    return handle
  }

  private enum Completion: Sendable {
    case closed
    case bound(NetEndpointHandle)
    case failed
  }

  private func run(
    within deadline: Duration, operation: @escaping @Sendable () async -> Completion
  ) async -> Completion? {
    let (events, output) = AsyncStream<Completion>.makeStream()
    let timeout = Task {
      await sleep(deadline)
      output.finish()
    }
    defer { timeout.cancel() }
    Task {
      let result = await operation()
      if case .terminated = output.yield(result), case let .bound(late) = result {
        await late.close()
      }
      output.finish()
    }
    return await events.first { _ in true }
  }
}
