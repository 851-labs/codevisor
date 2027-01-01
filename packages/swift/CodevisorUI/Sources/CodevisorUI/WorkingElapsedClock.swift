import Foundation
import Observation

@MainActor
@Observable
public final class WorkingElapsedClock {
  public static let shared = WorkingElapsedClock()

  public private(set) var now = Date()
  @ObservationIgnored private var watchers = 0
  @ObservationIgnored private var ticker: Task<Void, Never>?

  #if DEBUG
    @ObservationIgnored private var frozen = false

    public func freezeForReference(at date: Date) {
      ticker?.cancel()
      ticker = nil
      frozen = true
      now = date
    }
  #endif

  public func watch() {
    #if DEBUG
      guard !frozen else { return }
    #endif
    watchers += 1
    guard ticker == nil else { return }

    now = Date()
    ticker = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled else { return }
        self?.now = Date()
      }
    }
  }

  public func unwatch() {
    watchers = max(0, watchers - 1)
    guard watchers == 0 else { return }

    ticker?.cancel()
    ticker = nil
  }
}
