import Foundation
import Testing
@testable import CodevisorCoreMac

@Suite("StartupHealthWatch")
struct StartupHealthWatchTests {
  @Test("A launchd job gives up after three dead probes in a row; a live or unknown probe does not")
  func deadJobProbes() {
    var watch = makeWatch(attemptLimit: 100)

    #expect(watch.noteJobProbe(.stopped) == JobProbeNote(text: ", launchd job has no process (1/3)", givesUp: false))
    #expect(watch.noteJobProbe(.unknown) == JobProbeNote(text: ", launchd job state unknown", givesUp: false))
    #expect(watch.noteJobProbe(.stopped) == JobProbeNote(text: ", launchd job has no process (2/3)", givesUp: false))
    #expect(watch.noteJobProbe(.running(pid: 7)) == JobProbeNote(text: ", launchd job running", givesUp: false))
    #expect(watch.noteJobProbe(.stopped).givesUp == false)
    #expect(watch.noteJobProbe(.stopped).givesUp == false)
    #expect(watch.noteJobProbe(.stopped) == JobProbeNote(text: ", launchd job has no process (3/3)", givesUp: true))
  }

  @Test("Reports every eighth attempt and the last one, which progress can push out")
  func reportCadence() {
    var watch = makeWatch(attemptLimit: 10, progressAttemptLimit: 20)
    var reported: [Int] = []
    while watch.hasAttemptsLeft {
      watch.beginAttempt()
      if watch.attempt == 5 { watch.noteProgress(at: start) }
      if watch.isReportDue { reported.append(watch.attempt) }
    }

    #expect(reported == [8, 16, 24, 25])
    #expect(
      watch.timeoutMessage(logPath: "/log")
        == "Timed out waiting for Codevisor server after 25 attempt(s) (last probe: none). See /log")
  }

  @Test("Progress never shrinks the attempt budget")
  func progressKeepsLargerBudget() {
    var watch = makeWatch(attemptLimit: 30, progressAttemptLimit: 20)
    watch.noteProgress(at: start + .seconds(1))

    #expect(watch.attemptLimit == 30)
    #expect(watch.lastProgressAt == start + .seconds(1))
  }

  @Test("A process that reads its disk or computes counts as progress, and an idle one doesn't")
  func workCountsAsProgress() {
    var watch = makeWatch(attemptLimit: 30, progressAttemptLimit: 2400)
    func work(pid: Int32 = 7, seconds: Double = 0, megabytes: UInt64 = 0) -> ServerProcessWork {
      ServerProcessWork(pid: pid, cpuTime: .seconds(seconds), diskBytes: megabytes * 1_000_000)
    }
    func progress(after seconds: Int, _ work: ServerProcessWork) -> Duration {
      watch.noteWork(work, at: start + .seconds(seconds))
      return watch.lastProgressAt - start
    }

    #expect(progress(after: 1, work(seconds: 5, megabytes: 40)) == .zero)
    #expect(progress(after: 2, work(seconds: 5.9, megabytes: 40)) == .zero)
    #expect(watch.attemptLimit == 30)
    #expect(progress(after: 3, work(seconds: 6, megabytes: 40)) == .seconds(3))
    #expect(progress(after: 4, work(seconds: 6, megabytes: 41)) == .seconds(4))
    #expect(watch.attemptLimit == 2400)
    #expect(progress(after: 5, work(pid: 8, seconds: 90, megabytes: 900)) == .seconds(4))
  }

  @Test("A process that macOS still checks hasn't run a line yet, so its silence doesn't count")
  func launchCheckCountsAsProgress() {
    var watch = makeWatch(attemptLimit: 30, progressAttemptLimit: 2400)
    func progress(after seconds: Int, cpuTime: Duration) -> Duration {
      watch.noteWork(ServerProcessWork(pid: 7, cpuTime: cpuTime, diskBytes: 300_000), at: start + .seconds(seconds))
      return watch.lastProgressAt - start
    }

    #expect(progress(after: 5, cpuTime: .zero) == .seconds(5))
    #expect(progress(after: 599, cpuTime: .milliseconds(9)) == .seconds(599))
    #expect(progress(after: 600, cpuTime: .milliseconds(9)) == .seconds(599))
    #expect(progress(after: 601, cpuTime: .milliseconds(80)) == .seconds(599))
  }

  @Test("Reads the work of a live process only")
  func readsProcessWork() throws {
    let own = try #require(ServerProcessWork.read(pid: getpid()))

    #expect(own.cpuTime > .zero)
    #expect(ServerProcessWork.read(pid: -1) == nil)
  }

  private let start = ContinuousClock.now

  private func makeWatch(attemptLimit: Int, progressAttemptLimit: Int = 2400) -> StartupHealthWatch {
    StartupHealthWatch(
      expectedBootId: nil,
      requiresBundledIdentity: false,
      deadline: start + .milliseconds(100),
      lastProgressAt: start,
      stallTimeout: .milliseconds(20),
      attemptLimit: attemptLimit,
      progressAttemptLimit: progressAttemptLimit
    )
  }
}
