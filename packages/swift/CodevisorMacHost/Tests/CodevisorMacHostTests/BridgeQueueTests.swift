import Foundation
import Testing

@testable import CodevisorMacHost

struct BridgeQueueTests {
  @Test func disconnectDiscardsOnlyThatPeersTickets() {
    var queue = BridgeQueue()
    let message = Data("{}".utf8)
    #expect(queue.enqueue(message, peer: 8, id: "1", lane: .computerUse) == true)
    #expect(queue.enqueue(message, peer: 9, id: "1", lane: .computerUse) == true)
    #expect(queue.enqueue(message, peer: 8, id: "2", lane: .screenSharing) == true)
    var bytes = Data(count: 18)
    let size = bytes.withUnsafeMutableBytes { queue.take(.computerUse, into: $0) }
    #expect(size == 18)
    #expect(bytes[7] == 8)
    #expect(bytes[15] == 1)
    queue.disconnected(8, lanes: [.screenSharing, .computerUse])
    #expect(queue.finish(1) == nil)
    #expect(queue.finish(3) == nil)
    let next = bytes.withUnsafeMutableBytes { queue.take(.computerUse, into: $0) }
    #expect(next == 18)
    #expect(bytes[7] == 9)
    #expect(queue.finish(2)?.peer == 9)
    #expect(queue.finish(2) == nil)
    for lane in BridgeLane.allCases {
      bytes = Data(count: 16)
      let count = bytes.withUnsafeMutableBytes { queue.take(lane, into: $0) }
      #expect(count == 16)
      #expect(bytes[7] == 8)
      #expect(bytes[15] == 0)
    }
  }

  @Test func sizeChangeDoesNotLoseDisconnect() {
    var queue = BridgeQueue()
    #expect(queue.enqueue(Data("{}".utf8), peer: 1, id: "1", lane: .computerUse) == true)
    let empty = UnsafeMutableRawBufferPointer(start: nil, count: 0)
    #expect(queue.take(.computerUse, into: empty) == 18)
    queue.disconnected(1, lanes: [.computerUse])
    var bytes = Data(count: 18)
    let count = bytes.withUnsafeMutableBytes { queue.take(.computerUse, into: $0) }
    #expect(count == 0)
    #expect(queue.take(.computerUse, into: empty) == 16)
  }
}
