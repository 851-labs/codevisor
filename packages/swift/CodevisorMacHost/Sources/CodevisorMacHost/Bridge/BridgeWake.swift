import Foundation

final class BridgeWake: @unchecked Sendable {
  private enum State { case idle, ready, stopped }
  private let condition = NSCondition()
  private var state = State.stopped

  func start() {
    condition.withLock { state = .idle }
  }

  func stop() {
    condition.withLock {
      state = .stopped
      condition.broadcast()
    }
  }

  func signal() {
    condition.withLock {
      guard state == .idle else { return }
      state = .ready
      condition.signal()
    }
  }

  func wait(milliseconds: UInt64) -> Bool {
    condition.lock()
    defer { condition.unlock() }
    let deadline = Date(timeIntervalSinceNow: Double(milliseconds) / 1000)
    while state == .idle {
      if milliseconds == 0 { condition.wait() } else if !condition.wait(until: deadline) { break }
    }
    guard state != .stopped else { return false }
    state = .idle
    return true
  }
}
