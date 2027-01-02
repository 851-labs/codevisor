import Foundation

private final class ComputerUseCall: @unchecked Sendable {
  private let lock = NSLock()
  private var values: [Data] = []

  func send(_ ticket: UInt64, _ kind: String, _ value: [String: Any]) {
    let payload: [String: Any] = ["ticket": ticket, "kind": kind, "value": value]
    guard let bytes = try? JSONSerialization.data(withJSONObject: payload), bytes.count <= 8 * 1024 * 1024 else {
      send(ticket, "failed", ["message": "The capture response is too large."])
      return
    }
    lock.withLock { values.append(bytes) }
    Companion.shared.wake(.computerUse).signal()
  }

  func take(_ output: UnsafeMutablePointer<UInt8>?, _ capacity: UInt64) -> UInt64 {
    lock.withLock {
      guard let first = values.first else { return 0 }
      if let output, capacity >= first.count {
        first.copyBytes(to: output, count: first.count)
        values.removeFirst()
      }
      return UInt64(first.count)
    }
  }
}

private let responses = ComputerUseCall()

func captureReply(_ ticket: UInt64, _ kind: String, _ value: [String: Any] = [:]) {
  responses.send(ticket, kind, value)
}

func computerUseCall(
  _ op: UInt64, _ ticket: UInt64, _ input: UnsafePointer<UInt8>?, _ count: UInt64,
  _ output: UnsafeMutablePointer<UInt8>?, _ capacity: UInt64
) -> UInt64 {
  guard count <= 8 * 1024 * 1024, capacity <= 8 * 1024 * 1024, input != nil || count == 0 else { return 0 }
  if op == 100 { return responses.take(output, capacity) }
  guard (101...108).contains(op) || (110...120).contains(op) else { return 0 }
  let bytes = Data(UnsafeBufferPointer(start: input, count: Int(count)))
  let desk = ControlDesk.shared
  let session = { String(decoding: bytes, as: UTF8.self) }
  switch op {
  case 110: desk.use(ticket, bytes)
  case 111: desk.finishTurn(session())
  case 112: desk.close(session())
  case 113: desk.stop((try? JSONDecoder().decode([ControlDesk.Stopped].self, from: bytes)) ?? [])
  case 115: return ControlCursor.sample(bytes, output, capacity)
  case 116: desk.abandon(ticket)
  case 117: desk.primeLocalNetwork(ticket)
  case 118: desk.publish(bytes)
  case 120: return desk.isInUse(session()) ? 1 : 0
  default:
    DispatchQueue.main.async {
      if op == 114 {
        ControlCursor.apply((try? JSONDecoder().decode([ControlCursor].self, from: bytes)) ?? [])
        return
      }
      if op == 106 {
        ControlCursor.apply([])
        desk.publish(Data("[]".utf8))
        desk.forgetEverything()
      }
      if op == 119 {
        AppPreviews.shared.bringForward(session())
        return
      }
      MovieDevices.shared.receive(op, ticket, bytes)
    }
  }
  return 1
}
