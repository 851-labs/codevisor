import Testing
@testable import CodevisorClient

@Suite("Server state semantics")
struct ServerStateSemanticsTests {
  @Test("Unknown wire states remain distinguishable")
  func unknownStates() {
    #expect(ServerSandboxState(rawValue: "future") == .unknown("future"))
    #expect(ServerHarnessAuthFlowState(rawValue: "future") == .unknown("future"))
    #expect(ServerUpdateApplyPhase(rawValue: "future") == .unknown("future"))
    #expect(ServerUpdateRunPhase(rawValue: "future") == .unknown("future"))
    #expect(ServerMcpConnectionState(rawValue: "future") == .unknown("future"))
    #expect(LocalDataUpgradeState(rawValue: "future") == .unknown("future"))
  }

  @Test("A sandbox resolves the state its server reported")
  func sandboxState() {
    let sandbox = ServerSandbox(id: "sandbox", vendor: "tart", name: "Sandbox", state: "ready")

    #expect(sandbox.resolvedState == .ready)
  }

  @Test(
    "An update run is idle, pausing or holding only in that state",
    arguments: [
      ("idle", [true, false, false]),
      ("pausing", [false, true, false]),
      ("holding", [false, false, true]),
      ("updating", [false, false, false]),
      ("futureState", [false, false, false]),
    ]
  )
  func updateRunPredicates(state: String, expected: [Bool]) {
    let run = ServerUpdateRunState(state: state)

    #expect([run.isIdle, run.isPausing, run.isHoldingForAppUpdate] == expected)
  }

  @Test("An update report and an upgrade resolve the state they carry")
  func reportedStates() {
    let report = ServerUpdateApplyState(state: "draining", at: "2026-01-01T00:00:00Z")
    let upgrade = LocalDataUpgradeProgress(state: "completed", id: "upgrade", name: "Upgrade", completed: 1, total: 1)

    #expect(report.resolvedState == .draining)
    #expect(upgrade.resolvedState == .completed)
  }

  @Test("Only a revoked registration counts as revoked")
  func revokedRegistration() {
    let states = ["revoked", "active", nil].map {
      ServerCloudRegistration(connected: true, state: $0).isRevoked
    }

    #expect(states == [true, false, false])
  }
}
