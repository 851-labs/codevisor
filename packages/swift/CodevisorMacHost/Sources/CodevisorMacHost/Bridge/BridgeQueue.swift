import Foundation

enum BridgeLane: UInt64, CaseIterable {
  case computerUse = 2
  case screenSharing = 3
}

struct BridgeQueue {
  struct Envelope {
    let peer: UInt64
    let ticket: UInt64
    let message: Data
  }

  struct Pending {
    let peer: UInt64
    let id: String
  }

  private var inbox: [BridgeLane: [Envelope]] = [:]
  private var pending: [UInt64: Pending] = [:]
  private var next: UInt64 = 1
  private var queuedBytes = 0

  mutating func enqueue(_ data: Data, peer: UInt64, id: String, lane: BridgeLane) -> Bool {
    guard pending.count < 128, queuedBytes + data.count <= 16 * 1024 * 1024,
      inbox[lane, default: []].count < 128
    else { return false }
    let ticket = next
    next += 1
    pending[ticket] = Pending(peer: peer, id: id)
    inbox[lane, default: []].append(Envelope(peer: peer, ticket: ticket, message: data))
    queuedBytes += data.count
    return true
  }

  mutating func disconnected(_ peer: UInt64, lanes: Set<BridgeLane>) {
    pending = pending.filter { $0.value.peer != peer }
    for lane in lanes {
      inbox[lane]?.removeAll { item in
        if item.peer != peer { return false }
        queuedBytes -= item.message.count
        return true
      }
      inbox[lane, default: []].append(Envelope(peer: peer, ticket: 0, message: Data()))
    }
  }

  mutating func take(_ lane: BridgeLane, into buffer: UnsafeMutableRawBufferPointer) -> UInt64 {
    guard let item = inbox[lane]?.first else { return 0 }
    let size = 16 + item.message.count
    if buffer.isEmpty { return UInt64(size) }
    guard buffer.count == size else { return 0 }
    buffer.storeBytes(of: item.peer.bigEndian, as: UInt64.self)
    buffer.storeBytes(of: item.ticket.bigEndian, toByteOffset: 8, as: UInt64.self)
    item.message.copyBytes(to: UnsafeMutableRawBufferPointer(rebasing: buffer[16...]))
    queuedBytes -= item.message.count
    inbox[lane]?.removeFirst()
    return UInt64(size)
  }

  mutating func finish(_ ticket: UInt64) -> Pending? {
    pending.removeValue(forKey: ticket)
  }
}
