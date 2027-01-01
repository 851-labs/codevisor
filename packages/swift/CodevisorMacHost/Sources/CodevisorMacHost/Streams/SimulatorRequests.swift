import CodevisorClient
import Foundation

@MainActor
final class SimulatorRequests {
  static let shared = SimulatorRequests()
  private var host: SimulatorStreamHost?
  private var pending: [UInt64: Task<Void, Never>] = [:]

  private struct Envelope: Decodable { let request: ServerScreenSharingRequest }

  func receive(_ op: UInt64, _ ticket: UInt64, _ data: Data) {
    if op == 204 {
      for task in pending.values { task.cancel() }
      pending.removeAll()
      host?.shutdown()
      host = nil
      return
    }
    let simulator = host ?? SimulatorStreamHost()
    host = simulator
    pending[ticket] = Task {
      defer { pending[ticket] = nil }
      let response: ServerScreenSharingReply
      if let envelope = try? JSONDecoder().decode(Envelope.self, from: data) {
        response = await simulator.handle(envelope.request)
      } else {
        response = .init(status: "failed", message: "Invalid simulator request.")
      }
      guard !Task.isCancelled, let bytes = try? JSONEncoder().encode(response) else { return }
      let bridge = Companion.shared
      bridge.serial.async { _ = bridge.reply(ticket, data: bytes, failed: false) }
    }
  }
}
