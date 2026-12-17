import CodevisorCore
import Foundation
import Testing

@MainActor
struct ErrorReportingTests {
  private final class Sink: DiagnosticsSink {
    var captured: [ReportedError] = []
    func capture(_ error: ReportedError) { captured.append(error) }
    func setEnabled(_: Bool) {}
    func setContext(_: TelemetryContext) {}
    func noteSyncEvent(machineIsLocal _: Bool, kind _: String) {}
  }

  @Test func expectedFailuresStayVisibleWithoutOpeningIssues() {
    let prior = Diagnostics.sink
    let sink = Sink()
    Diagnostics.sink = sink
    let reporter = ErrorReporter()
    defer {
      reporter.dismissAll()
      Diagnostics.sink = prior
    }

    reporter.report("Archive timed out", error: CloudRelayTransportError.timedOut)
    reporter.report("Already answered", error: CodevisorServerClientError.httpStatus(409, "stale"))
    reporter.report("Cancelled", error: CancellationError())
    #expect(reporter.entries.map(\.title) == ["Archive timed out", "Already answered", "Cancelled"])

    reporter.report("Invalid frame", error: CloudRelayTransportError.invalidFrame)
    reporter.report("Storage failure", error: CodevisorServerClientError.httpStatus(500, "failed"))
    reporter.report(.persistenceWriteFailed, title: "Save failed", error: POSIXError(.EACCES))
    #expect(sink.captured.map(\.title) == ["Invalid frame", "Storage failure", "Save failed"])
  }
}
