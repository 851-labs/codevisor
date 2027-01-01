import Foundation
import ScreenSharingV2

final class ScreenStream: ScreenSharingV2MessageStream, Sendable {
  private let id: UInt64
  private let operation: UInt64
  private let inbox = AsyncStream<Data>.makeStream(bufferingPolicy: .bufferingOldest(128))

  init(id: UInt64, operation: UInt64) {
    self.id = id
    self.operation = operation
  }

  func send(_ payload: Data) async throws {
    guard ScreenConnection.invoke(id, operation, payload) == 1 else { throw CancellationError() }
  }

  func push(_ data: Data) -> Bool {
    if case .dropped = inbox.continuation.yield(data) { return false }
    return true
  }

  func receive() async throws -> Data? {
    for await data in inbox.stream { return data }
    return nil
  }

  func end() { inbox.continuation.finish() }
  func finish() async { end() }
}
