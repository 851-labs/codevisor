import Foundation
import os

public final class LaunchTimeline: Sendable {
  public enum Step: String, Sendable {
    case appStarted = "app_started"
    case storageOpened = "storage_opened"
    case stateLoaded = "state_loaded"
    case environmentReady = "environment_ready"
    case firstScreen = "first_screen"
    case sidebarCompleted = "sidebar_completed"
  }

  public static let shared = LaunchTimeline()

  private let processStartedAt = LaunchTimeline.processStartDate()
  private let reached = OSAllocatedUnfairLock<Set<Step>>(initialState: [])

  public func mark(_ step: Step) {
    guard reached.withLock({ $0.insert(step).inserted }) else { return }

    let milliseconds = Int((Date().timeIntervalSince(processStartedAt) * 1_000).rounded())
    Log.launch.notice("launch step=\(step.rawValue, privacy: .public) ms=\(milliseconds, privacy: .public)")
  }

  private static func processStartDate() -> Date {
    var process = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var query = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    guard sysctl(&query, UInt32(query.count), &process, &size, nil, 0) == 0 else { return Date() }

    let started = process.kp_proc.p_starttime
    return Date(timeIntervalSince1970: TimeInterval(started.tv_sec) + TimeInterval(started.tv_usec) / 1_000_000)
  }
}
