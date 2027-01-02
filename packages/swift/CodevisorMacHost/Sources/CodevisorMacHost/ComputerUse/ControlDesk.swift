import ComputerUse
import Foundation

private let stoppedMessage =
  "Computer Use for this app was stopped from the Codevisor menu bar. Start a new session to control it again."

final class ControlDesk: @unchecked Sendable {
  struct Stopped: Decodable, Hashable {
    let session: String
    let pid: pid_t
  }

  static let shared = ControlDesk()

  private let lock = NSLock()
  private var stopped: Set<Stopped> = []
  private var abandoned: Set<UInt64> = []
  private var lines: [String: DispatchQueue] = [:]
  private var inUse: Set<String> = []
  private let hands = ComputerUseHands(watcher: DeskWatcher())

  func start() { hands.startMonitoring() }

  func stop(_ controls: [Stopped]) { lock.withLock { stopped = Set(controls) } }

  func abandon(_ ticket: UInt64) { _ = lock.withLock { abandoned.insert(ticket) } }

  func use(_ ticket: UInt64, _ message: Data) {
    let session = Self.read(message)["sessionId"] as? String ?? ""
    line(session).async { [self] in answer(ticket, Result { try use(ticket, Self.read(message), session: session) }) }
  }

  private func use(_ ticket: UInt64, _ request: [String: Any], session: String) throws -> [String: Any] {
    guard let tool = request["tool"] as? String else { throw BridgeError("Invalid request.") }
    let budget = ComputerUseReadBudget(
      budgetMilliseconds: (request["budgetMs"] as? NSNumber)?.doubleValue,
      clientDisconnected: { [self] in lock.withLock { abandoned.contains(ticket) } })
    return try hands.use(
      tool, arguments: request["arguments"] as? [String: Any] ?? [:], sessionID: session,
      agentLabel: request["agentLabel"] as? String, budget: budget)
  }

  private static func read(_ message: Data) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: message)) as? [String: Any] ?? [:]
  }

  func primeLocalNetwork(_ ticket: UInt64) {
    DispatchQueue.global().async { [self] in answer(ticket, .success(LocalNetworkPrimer.reply())) }
  }

  func finishTurn(_ session: String) {
    line(session).async { [self] in hands.finishTurn(sessionID: session) }
  }

  func close(_ session: String) {
    line(session).async { [self] in
      hands.close(sessionID: session)
      _ = lock.withLock { lines.removeValue(forKey: session) }
    }
  }

  func forgetEverything() { hands.forgetEverything() }

  func publish(_ controls: Data) {
    let controls = (try? JSONDecoder().decode([AppPreviews.Control].self, from: controls)) ?? []
    lock.withLock { inUse = Set(controls.map { $0.session.lowercased() }) }
    DispatchQueue.main.async { AppPreviews.shared.apply(controls) }
  }

  func isInUse(_ session: String) -> Bool { lock.withLock { inUse.contains(session.lowercased()) } }

  func isStopped(_ control: Stopped) -> Bool { lock.withLock { stopped.contains(control) } }

  private func line(_ session: String) -> DispatchQueue {
    lock.withLock {
      if let line = lines[session] { return line }
      let line = DispatchQueue(label: "codevisor.computer-use", qos: .userInitiated)
      lines[session] = line
      return line
    }
  }

  private func answer(_ ticket: UInt64, _ result: Result<[String: Any], any Error>) {
    _ = lock.withLock { abandoned.remove(ticket) }
    let value: [String: Any]
    let failed: Bool
    switch result {
    case .success(let reply): (value, failed) = (reply, false)
    case .failure(let error):
      (value, failed) = (
        ["message": String(describing: error), "code": (error as? BridgeError)?.code ?? ""], true
      )
    }
    let bytes = (try? JSONSerialization.data(withJSONObject: value)) ?? Data()
    let bridge = Companion.shared
    _ = bridge.serial.sync { bridge.reply(ticket, data: bytes, failed: failed) }
    captureReply(ticket, "answered")
  }
}

private struct DeskWatcher: ComputerUseWatcher {
  func requireControlAllowed(sessionID: String, pid: pid_t, resuming: Bool) throws {
    if ControlDesk.shared.isStopped(.init(session: sessionID, pid: pid)) { throw BridgeError(stoppedMessage) }
  }

  func activate(_ control: ComputerUseControl) {
    let frame = control.windowFrame
    captureReply(
      0, "control",
      [
        "session": control.sessionID, "agent": control.agentLabel ?? "", "app": control.appName,
        "pid": control.pid, "window": control.windowID ?? 0,
        "bounds": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height],
      ])
  }

  func moveCursor(sessionID: String, to point: CGPoint, pulse: Bool) {
    captureReply(0, "pointer", ["session": sessionID, "x": point.x, "y": point.y, "pulse": pulse])
  }
}
