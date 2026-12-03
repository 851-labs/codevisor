import Foundation

@MainActor
final class VoiceCallMilestone {
  private var outcome: Bool?
  private var waiters: [CheckedContinuation<Bool, Never>] = []

  func settle(_ wasReached: Bool) {
    guard outcome == nil else { return }

    outcome = wasReached
    for waiter in waiters { waiter.resume(returning: wasReached) }
    waiters = []
  }

  func wasReached(within limit: Duration) async -> Bool {
    if let outcome { return outcome }

    let giveUp = Task {
      guard (try? await Task.sleep(for: limit)) != nil else { return }
      settle(false)
    }
    defer { giveUp.cancel() }
    return await withCheckedContinuation { waiters.append($0) }
  }
}
