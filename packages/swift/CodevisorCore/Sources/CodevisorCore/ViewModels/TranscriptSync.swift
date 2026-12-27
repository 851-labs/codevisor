import Foundation
import Observation

@MainActor
@Observable
final class TranscriptSync {
  enum Request: Hashable {
    case activity(String)
    case earlier(String)
    case body(UUID)
    case tool(String, String)
  }

  private let scheduler: SessionConnectionRecoveryScheduler
  private var tasks: [Request: Task<Void, Never>] = [:]
  var isBusy: Bool { !tasks.isEmpty }

  init(scheduler: SessionConnectionRecoveryScheduler) {
    self.scheduler = scheduler
  }

  func start(_ request: Request, operation: @escaping @MainActor () async throws -> Void) {
    guard tasks[request] == nil else { return }
    tasks[request] = Task { [weak self, scheduler] in
      defer {
        if !Task.isCancelled { self?.tasks[request] = nil }
      }
      var delay = Duration.seconds(1)
      while !Task.isCancelled {
        do {
          try await operation()
          return
        } catch {
          guard !Task.isCancelled, Self.shouldRetry(error, delay: delay) else { return }
          do { try await scheduler.sleep(delay) } catch { return }
          delay = min(delay * 2, .seconds(30))
        }
      }
    }
  }

  private static func shouldRetry(_ error: any Error, delay: Duration) -> Bool {
    if case CodevisorServerClientError.httpStatus(404, _) = error { return delay <= .seconds(4) }
    if case .failed(_, retryable: true) = SessionHistoryLoadOutcome.failure(for: error) { return true }
    return false
  }

  func prepareForRefresh() -> Set<String> {
    var requested = Set<String>()
    for request in tasks.keys {
      switch request {
      case let .activity(id): requested.insert(id)
      case .body: break
      case .earlier, .tool: continue
      }
      tasks.removeValue(forKey: request)?.cancel()
    }
    return requested
  }

  func cancelAll() {
    for task in tasks.values { task.cancel() }
    tasks.removeAll()
  }
}
