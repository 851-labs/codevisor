import Foundation

public struct FeedMediaMissing: LocalizedError {
  private static let notFound = 404

  init?(after failures: [any Error]) {
    guard failures.contains(where: Self.isNotFound) else { return nil }
  }

  public var errorDescription: String? {
    "This file hasn't arrived from the machine it was posted on yet."
  }

  private static func isNotFound(_ error: any Error) -> Bool {
    guard case let .httpStatus(status, _) = error as? CodevisorServerClientError else { return false }

    return status == notFound
  }
}
