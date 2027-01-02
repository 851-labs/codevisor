import Foundation
import Testing
@testable import ComputerUse

@Suite("Computer Use ends in the middle of an action")
struct ComputerUseConsentTests {
  @Test("No further key is sent once the action has to end")
  func typingEnds() {
    let hands = ComputerUseHands(watcher: Watcher())
    #expect(throws: BridgeError.self) {
      try ComputerUseConsent.$current.withValue(ComputerUseConsent { throw BridgeError("stopped") }) {
        try hands.typeText("Lemon", pid: 0)
      }
    }
  }

  @Test("A person's Stop ends it, with the reason of the app's menu")
  func stopped() {
    let hands = ComputerUseHands(watcher: Watcher(isStopped: true))
    let consent = hands.consent(sessionID: "chat", pid: getpid(), budget: .unlimited)
    #expect(reason(consent) == "Stopped by the person.")
  }

  @Test("It ends when the chat is closed or its time is over, because nobody waits for it")
  func nobodyWaits() {
    let hands = ComputerUseHands(watcher: Watcher())
    let closed = ComputerUseReadBudget(budgetMilliseconds: nil, clientDisconnected: { true })
    let over = ComputerUseReadBudget(budgetMilliseconds: 0)
    for budget in [closed, over] {
      let consent = hands.consent(sessionID: "chat", pid: getpid(), budget: budget)
      #expect(reason(consent)?.hasPrefix("The agent stopped waiting") == true)
    }
  }

  @Test("It ends when the app has quit")
  func appQuit() throws {
    let gone = Process()
    gone.executableURL = URL(fileURLWithPath: "/usr/bin/true")
    try gone.run()
    gone.waitUntilExit()
    let hands = ComputerUseHands(watcher: Watcher())
    let consent = hands.consent(sessionID: "chat", pid: gone.processIdentifier, budget: .unlimited)
    #expect(reason(consent)?.hasPrefix("The app quit") == true)
  }

  private func reason(_ consent: () throws -> Void) -> String? {
    do { try consent() } catch { return String(describing: error) }
    return nil
  }
}

private struct Watcher: ComputerUseWatcher {
  var isStopped = false

  func requireControlAllowed(sessionID: String, pid: pid_t, resuming: Bool) throws {
    if isStopped { throw BridgeError("Stopped by the person.") }
  }
  func activate(_ control: ComputerUseControl) {}
  func moveCursor(sessionID: String, to point: CGPoint, pulse: Bool) {}
}
