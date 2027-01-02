import CodevisorClient
import Foundation

@MainActor
final class StreamRequests {
  static let shared = StreamRequests()
  private var simulators: (host: SimulatorStreamHost, own: SimulatorOwnScreens)?
  private var apps: AppPreviewHost?
  private var pending: [UInt64: Task<Void, Never>] = [:]

  private struct Envelope: Decodable { let request: ServerScreenSharingRequest }

  var ownScreens: SimulatorOwnScreens { simulatorHosts.own }

  private var simulatorHosts: (host: SimulatorStreamHost, own: SimulatorOwnScreens) {
    if let simulators { return simulators }
    let host = SimulatorStreamHost()
    let hosts = (host: host, own: SimulatorOwnScreens(host: host))
    simulators = hosts
    return hosts
  }

  func receive(_ op: UInt64, _ ticket: UInt64, _ data: Data) {
    if op == 204 {
      for task in pending.values { task.cancel() }
      pending.removeAll()
      simulators?.own.shutdown()
      simulators?.host.shutdown()
      simulators = nil
      apps?.shutdown()
      apps = nil
      return
    }
    pending[ticket] = Task {
      defer { pending[ticket] = nil }
      let response: ServerScreenSharingReply
      if let envelope = try? JSONDecoder().decode(Envelope.self, from: data) {
        response = await answer(envelope.request)
      } else {
        response = .init(status: "failed", message: "Invalid request.")
      }
      guard !Task.isCancelled, let bytes = try? JSONEncoder().encode(response) else { return }
      let bridge = Companion.shared
      bridge.serial.async { _ = bridge.reply(ticket, data: bytes, failed: false) }
    }
  }

  private func answer(_ request: ServerScreenSharingRequest) async -> ServerScreenSharingReply {
    if AppPreviewTarget.sessionID(from: request.displayId) != nil {
      let host = apps ?? AppPreviewHost()
      apps = host
      return await host.handle(request)
    }
    return await simulatorHosts.host.handle(request)
  }
}
