import Foundation

@_cdecl("cv_mac_bridge_v1")
public func macBridgeCall(
  _ op: UInt64, _ ticket: UInt64, _ input: UnsafePointer<UInt8>?, _ count: UInt64,
  _ output: UnsafeMutablePointer<UInt8>?, _ capacity: UInt64
) -> UInt64 {
  #if CODEVISOR_COMPUTER_USE
    if (100...199).contains(op) {
      return computerUseCall(op, ticket, input, count, output, capacity)
    }
  #endif
  if op == 221 {
    guard Thread.isMainThread else { return 0 }
    let archive = MainActor.assumeIsolated { ScreenClipboard.shared.read(automatic: ticket == 1, size: capacity) }
    if let output, capacity == UInt64(archive.count) { archive.copyBytes(to: output, count: archive.count) }
    return UInt64(archive.count)
  }
  if op == 222 {
    guard Thread.isMainThread, let input, count > 0 else { return 0 }
    let archive = Data(bytes: input, count: Int(count))
    return MainActor.assumeIsolated { ScreenClipboard.shared.write(archive) } ? 1 : 0
  }
  guard count <= 32 * 1024 * 1024, capacity <= 8 * 1024 * 1024 + 16,
    input != nil || count == 0, output != nil || capacity == 0
  else { return 0 }
  let given = UnsafeBufferPointer(start: input, count: Int(count))
  let room = UnsafeMutableRawBufferPointer(start: output, count: Int(capacity))
  if op == 200 { return ScreenEvents.take(output, capacity) }
  if (201...211).contains(op) {
    let bytes = Data(given)
    DispatchQueue.main.async { ScreenDevices.shared.receive(op, ticket, bytes) }
    return 1
  }
  if let call = SimulatorCall(rawValue: op) { return call.answer(ticket, Data(given), room) }
  if let call = DictationCall(rawValue: op) { return call.answer(ticket, room) }
  return companionCall(op, ticket, given, room)
}

private func companionCall(
  _ op: UInt64, _ ticket: UInt64, _ given: UnsafeBufferPointer<UInt8>, _ room: UnsafeMutableRawBufferPointer
) -> UInt64 {
  let bridge = Companion.shared
  if op == 6 || op == 7 {
    return bridge.wake(op == 6 ? .computerUse : .screenSharing).wait(milliseconds: ticket) ? 1 : 0
  }
  return bridge.serial.sync {
    if op == 1 {
      bridge.stop()
      return 1
    }
    if let lane = BridgeLane(rawValue: op) {
      return bridge.take(lane, into: room)
    }
    let bytes = Data(given)
    if op == 0, let path = String(data: bytes, encoding: .utf8) {
      guard bridge.start(directory: path) else { return 0 }
      #if CODEVISOR_COMPUTER_USE
        ControlDesk.shared.start()
      #endif
      return 1
    }
    if op == 4 || op == 5 {
      return bridge.reply(ticket, data: bytes, failed: op == 5) ? 1 : 0
    }
    return 0
  }
}
