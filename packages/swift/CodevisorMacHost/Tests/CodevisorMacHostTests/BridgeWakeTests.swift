import Testing

@testable import CodevisorMacHost

struct BridgeWakeTests {
  @Test func queuedSignalSurvivesUntilWaitAndStopWins() {
    let wake = BridgeWake()
    wake.start()
    wake.signal()
    #expect(wake.wait(milliseconds: 0))
    wake.signal()
    wake.stop()
    wake.signal()
    #expect(!wake.wait(milliseconds: 0))
  }

  @Test func stopReleasesWaiter() async {
    let wake = BridgeWake()
    wake.start()
    let waiting = Task.detached { wake.wait(milliseconds: 0) }
    wake.stop()
    #expect(await waiting.value == false)
  }
}
