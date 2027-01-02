import Darwin

public nonisolated struct ServerProcessWork: Equatable, Sendable {
  public typealias Reader = @MainActor (pid_t) -> ServerProcessWork?

  let pid: pid_t
  let cpuTime: Duration
  let diskBytes: UInt64

  private static let firstLinesCPUTime: Duration = .milliseconds(50)
  private static let noticeableCPUTime: Duration = .seconds(1)
  private static let noticeableDiskBytes: UInt64 = 1_000_000

  var isHeldByLaunchCheck: Bool { cpuTime < Self.firstLinesCPUTime }

  func isAhead(of before: ServerProcessWork) -> Bool {
    pid == before.pid
      && (cpuTime - before.cpuTime >= Self.noticeableCPUTime
        || diskBytes >= before.diskBytes + Self.noticeableDiskBytes)
  }

  public static func read(pid: pid_t) -> ServerProcessWork? {
    var usage = rusage_info_v4()
    let result = withUnsafeMutablePointer(to: &usage) { pointer in
      pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
    }
    guard result == 0 else { return nil }

    return ServerProcessWork(
      pid: pid,
      cpuTime: duration(ofTicks: usage.ri_user_time + usage.ri_system_time),
      diskBytes: usage.ri_diskio_bytesread + usage.ri_diskio_byteswritten
    )
  }

  private static func duration(ofTicks ticks: UInt64) -> Duration {
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    return .nanoseconds(Double(ticks) * Double(timebase.numer) / Double(timebase.denom))
  }
}
