import CodevisorClient
import CodevisorCore
import Foundation

enum AttachmentPreviewOutcome: Sendable {
  case loaded(AttachmentPreviewImage)
  case unavailable
  case failed

  init(failure error: any Error) {
    self = Self.isPermanent(error) ? .unavailable : .failed
  }

  private static func isPermanent(_ error: any Error) -> Bool {
    if CodevisorServerClientError.isRefusal(error) { return true }
    guard case .fileNotCapturedYet = error as? SessionControllerError else { return false }
    return true
  }
}

public struct AttachmentPreviewBackoff: Sendable {
  public static let standard = AttachmentPreviewBackoff(first: .seconds(1), longest: .seconds(30))

  private static let maximumDoublings = 16

  let first: Duration
  let longest: Duration

  public init(first: Duration, longest: Duration) {
    self.first = first
    self.longest = longest
  }

  func delay(afterAttempt attempt: Int) -> Duration {
    min(longest, first * (1 << min(attempt, Self.maximumDoublings)))
  }

  func wait(afterAttempt attempt: Int) async -> Bool {
    do {
      try await Task.sleep(for: delay(afterAttempt: attempt))
      return true
    } catch {
      return false
    }
  }
}
