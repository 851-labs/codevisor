import Dispatch
import Foundation

#if canImport(Darwin)
  import Darwin
#else
  import Glibc
#endif

final class BridgePeer: @unchecked Sendable {
  private let fd: Int32
  private let reader: DispatchSourceRead
  private let writer: DispatchSourceWrite
  private var output = Data()
  var input = Data()
  var authenticated = false
  var lanes: Set<BridgeLane> = []

  init(fd: Int32, queue: DispatchQueue) {
    self.fd = fd
    reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    writer = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: queue)
  }

  func start(onRead: @escaping @Sendable () -> Void, onFailure: @escaping @Sendable () -> Void) {
    reader.setEventHandler(handler: onRead)
    writer.setEventHandler { [weak self] in
      guard let self, !self.output.isEmpty else { return }
      #if canImport(Darwin)
        let flags: Int32 = 0
      #else
        let flags = Int32(MSG_NOSIGNAL)
      #endif
      let n = self.output.withUnsafeBytes { send(self.fd, $0.baseAddress, $0.count, flags) }
      if n < 0 && (errno == EAGAIN || errno == EINTR) { return }
      guard n > 0 else { return onFailure() }
      self.output.removeFirst(n)
      if self.output.isEmpty { self.writer.suspend() }
    }
    reader.setCancelHandler { [writer] in writer.cancel() }
    writer.setCancelHandler { [fd] in close(fd) }
    reader.activate()
  }

  func receive() -> Bool {
    var bytes = [UInt8](repeating: 0, count: 16384)
    let n = recv(fd, &bytes, bytes.count, 0)
    if n < 0 { return errno == EAGAIN || errno == EINTR }
    if n == 0 { return false }
    input.append(bytes, count: n)
    return true
  }

  func write(_ message: [String: Any]) -> Bool {
    guard let data = try? JSONSerialization.data(withJSONObject: message),
      output.count + data.count <= 32 * 1024 * 1024
    else { return false }
    let wake = output.isEmpty
    output.append(data)
    output.append(10)
    if wake { writer.resume() }
    return true
  }

  func closePeer() {
    reader.cancel()
    if output.isEmpty { writer.resume() }
    output.removeAll()
  }
}
