import Foundation

@MainActor
final class MachineConnectSignal {
  private var waiters: [String: [UUID: AsyncStream<Void>.Continuation]] = [:]

  func subscribe(for machineId: String) -> AsyncStream<Void> {
    let waiterId = UUID()
    let (connects, continuation) = AsyncStream.makeStream(of: Void.self)
    continuation.onTermination = { [weak self] _ in
      Task { @MainActor in self?.release(waiterId, on: machineId) }
    }
    waiters[machineId, default: [:]][waiterId] = continuation
    return connects
  }

  func fire(for machineId: String) {
    let released = waiters.removeValue(forKey: machineId) ?? [:]
    for continuation in released.values {
      continuation.yield()
      continuation.finish()
    }
  }

  private func release(_ waiterId: UUID, on machineId: String) {
    waiters[machineId]?.removeValue(forKey: waiterId)
  }
}
