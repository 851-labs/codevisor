import CodevisorClient
import Foundation
import Synchronization

struct ScreenEvent: Encodable {
  let ticket: UInt64
  let kind: String
  var displays: [ServerScreenSharingDisplay] = []
  var challenge: ServerScreenSharingChallenge?
  var media: ServerScreenSharingMediaGrant?
  var token: String?
  var codec: String?
}

enum ScreenEvents {
  private static let queue = Mutex<[Data]>([])

  static func send(_ event: ScreenEvent) {
    guard let data = try? JSONEncoder().encode(event) else { return }
    queue.withLock { $0.append(data) }
    Companion.shared.wake(.screenSharing).signal()
  }

  static func take(_ output: UnsafeMutablePointer<UInt8>?, _ capacity: UInt64) -> UInt64 {
    queue.withLock { queue in
      guard let first = queue.first else { return 0 }
      if let output, first.count == capacity {
        first.copyBytes(to: output, count: first.count)
        queue.removeFirst()
      }
      return UInt64(first.count)
    }
  }
}
