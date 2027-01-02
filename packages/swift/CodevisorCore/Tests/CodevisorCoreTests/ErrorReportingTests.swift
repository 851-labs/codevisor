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
    #expect(sink.captured.map(\.issue) == ["reported_error", "reported_error", "persistence_write_failed"])
  }

  @Test func aReportSaysWhereItCameFromAndNothingOfTheText() {
    let prior = Diagnostics.sink
    let sink = Sink()
    Diagnostics.sink = sink
    let reporter = ErrorReporter()
    defer {
      reporter.dismissAll()
      Diagnostics.sink = prior
    }

    reporter.report("Couldn't open Maren's plan", message: "HTTP 529 for Merger with Norrland Bank")

    let reported = sink.captured.first
    #expect(reported?.words == "HTTP 529")
    #expect(reported?.site.file == "CodevisorCoreTests/ErrorReportingTests.swift")
    #expect(reported?.site.function == "aReportSaysWhereItCameFromAndNothingOfTheText()")
  }

  @Test func aReportThatStaysOutlivesTheOthers() async {
    let reporter = ErrorReporter()
    reporter.autoDismissDelay = .zero
    reporter.report("Stays", staysUntilDismissed: true)
    reporter.report("Goes")

    while reporter.entries.count > 1 { await Task.yield() }

    #expect(reporter.entries.map(\.title) == ["Stays"])
  }

  @Test func anUnknownErrorDomainIsNotNamed() {
    let error = NSError(domain: "Maren Lindqvist", code: 7)
    #expect(ReportedError(site: DiagnosticSite(), detail: nil, error: error).errorType == "NSError 7")
  }
}
