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
  if op == 109 { ControlApplications.list(ticket); return 1 }
  guard (101...108).contains(op) || (110...118).contains(op) else { return 0 }
  let bytes = Data(UnsafeBufferPointer(start: input, count: Int(count)))
  if op == 116 { ControlChange.run(ticket, bytes); return 1 }
  if op == 115 { return ControlCursor.sample(bytes, output, capacity) }
  DispatchQueue.main.async {
    switch op {
    case 114:
      ControlCursor.apply((try? JSONDecoder().decode([ControlCursor].self, from: bytes)) ?? [])
    case 106:
      ControlCursor.apply([])
      ControlInput.cancel(0)
      ControlElements.shared.retain([])
      MovieDevices.shared.receive(op, ticket, bytes)
    case 112: ControlInput.run(ticket, bytes)
    case 113: ControlInput.cancel(ticket)
    case 117: ControlApplications.available(ticket)
    case 118: ControlApplications.launch(ticket, bytes)
    case 110: ControlApplications.candidates(ticket)
    case 111: ControlWindow.read(ticket, bytes)
    default: MovieDevices.shared.receive(op, ticket, bytes)
    }
  }
  return 1
}
