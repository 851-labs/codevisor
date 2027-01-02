import Foundation
import ScreenSharingV2
import Synchronization

final class ScreenConnection: ScreenSharingV2Connection, ScreenSharingMediaTransport, @unchecked Sendable {
  typealias Notify = @convention(c) (UInt64, UInt64, UnsafeRawPointer?, Int) -> Void
  typealias Call =
    @Sendable @convention(c) (
      UInt64, UInt64, UnsafeRawPointer?, Int, UnsafeRawPointer?, Int, UnsafeMutablePointer<UInt64>?, Notify
    ) -> UInt64

  private static let native: Call? = {
    guard let dir = Bundle.main.executableURL?.deletingLastPathComponent(),
      let library = dlopen(dir.appendingPathComponent("libscreen_channel.dylib").path, RTLD_LOCAL | RTLD_NOW),
      let symbol = dlsym(library, "cv_screen_host_v1")
    else { return nil }
    return unsafeBitCast(symbol, to: Call.self)
  }()
  private static let current = Mutex<[UInt64: ScreenConnection]>([:])
  private static let host = Mutex<String?>(nil)
  let id: UInt64
  let remoteId: String
  let route: ScreenSharingV2Route? = nil
  private let offer: @Sendable (Data) -> Void
  private let ended = AsyncStream<Void>.makeStream()
  private let streams = AsyncStream<ScreenStream>.makeStream(bufferingPolicy: .bufferingOldest(8))
  private let feedback = AsyncStream<ScreenSharingMediaEvent>.makeStream(bufferingPolicy: .bufferingNewest(256))
  private let channels: [ScreenStream]

  private let token: String

  init(id: UInt64, viewer: String, token: String, offer: @escaping @Sendable (Data) -> Void) {
    self.id = id
    self.token = token
    remoteId = viewer
    self.offer = offer
    channels = (10..<18).map { ScreenStream(id: id, operation: $0) }
  }

  static var key: String? {
    guard invoke(0, 0) == 1 else { return nil }
    return host.withLock { $0 }
  }

  func listen() throws {
    guard
      Self.current.withLock({ current in
        guard current[id] == nil else { return false }
        current[id] = self
        return true
      })
    else { throw CancellationError() }
    guard Self.invoke(id, 1, Data("\(remoteId)\n\(token)".utf8)) == 1 else {
      close()
      throw CancellationError()
    }
  }

  static func invoke(
    _ id: UInt64, _ op: UInt64, _ data: Data = Data(), frame: UnsafeRawBufferPointer? = nil,
    output: UnsafeMutablePointer<UInt64>? = nil
  ) -> UInt64 {
    data.withUnsafeBytes { bytes in
      native?(id, op, bytes.baseAddress, bytes.count, frame?.baseAddress, frame?.count ?? 0, output) {
        id, kind, pointer, count in
        let data = pointer.map { Data(bytes: $0, count: count) } ?? Data()
        if kind == 0 {
          ScreenConnection.host.withLock { $0 = String(data: data, encoding: .utf8) }
          return
        }
        guard let connection = ScreenConnection.current.withLock({ $0[id] }) else { return }
        connection.receive(kind, data)
      } ?? 0
    }
  }

  private func receive(_ kind: UInt64, _ data: Data) {
    switch kind {
    case 1: offer(data)
    case 2:
      if let event = Self.event(data) { feedback.continuation.yield(event) }
    case 3: close()
    case 10...17: streams.continuation.yield(channels[Int(kind - 10)])
    case 20...27:
      if !channels[Int(kind - 20)].push(data) { close() }
    case 30...37:
      channels[Int(kind - 30)].end()
      if kind == 30 { close() }
    default: break
    }
  }

  private static func event(_ data: Data) -> ScreenSharingMediaEvent? {
    guard data.count == 48 else { return nil }
    let values = data.withUnsafeBytes { bytes in
      (0..<6).map { bytes.loadUnaligned(fromByteOffset: $0 * 8, as: UInt64.self) }
    }
    let stream = UInt8(truncatingIfNeeded: values[1])
    switch values[0] {
    case 1:
      return .frameAcked(
        .init(
          stream: stream, frame: UInt32(values[2]), queuedUs: values[3], sendingUs: values[4], ackedAfterUs: values[5]))
    case 2: return .frameLost(stream: stream, frame: UInt32(values[2]))
    case 3: return .ltrAcked(stream: stream, token: values[2])
    case 4: return .refreshRequested(stream: stream, keyframe: values[2] != 0)
    default: return nil
    }
  }

  func acceptStream() async throws -> any ScreenSharingV2MessageStream {
    for await stream in streams.stream { return stream }
    throw CancellationError()
  }

  func openStream() async throws -> any ScreenSharingV2MessageStream { throw CancellationError() }
  func openMedia() async -> any ScreenSharingMediaTransport { self }
  func mediaStatistics() -> [String: String] { [:] }
  func closed() async -> String {
    for await _ in ended.stream {}
    return "Screen sharing ended"
  }

  func close(_ reason: String) { close() }
  func close() {
    let removed = Self.current.withLock { current in
      guard current[id] === self else { return false }
      current[id] = nil
      return true
    }
    guard removed else { return }
    _ = Self.invoke(id, 99)
    for channel in channels { channel.end() }
    feedback.continuation.finish()
    streams.continuation.finish()
    ended.continuation.finish()
  }

  func nextEvent() async -> ScreenSharingMediaEvent? {
    for await event in feedback.stream { return event }
    return nil
  }

  func send(_ tile: ScreenSharingEncodedTile, meta: Data) throws -> UInt32 {
    var header = Data([UInt8(tile.tile), tile.isKeyFrame ? 1 : 0, tile.recovers ? 1 : 0, tile.ltrToken == nil ? 0 : 1])
    withUnsafeBytes(of: (tile.ltrToken ?? 0).bigEndian) { header.append(contentsOf: $0) }
    header.append(meta)
    let result = tile.accessUnit.withUnsafeBytes { Self.invoke(id, 2, header, frame: $0) }
    guard result > 0 else { throw CancellationError() }
    return UInt32(result - 1)
  }

  private var stats: [UInt64] {
    var values = [UInt64](repeating: 0, count: 7)
    _ = Self.invoke(id, 3, output: &values)
    return values
  }

  func admission() -> ScreenSharingMediaAdmission {
    let values = stats
    return .init(
      admit: values[0] != 0, backlogBytes: values[1], estimateKbps: values[2], encoderCeilingKbps: values[3],
      sampled: values[4] != 0)
  }

  var roundTripUs: UInt64 { stats[5] }
  var lossRate: Double { Double(bitPattern: stats[6]) }
  func sendDatagram(_ kind: ScreenSharingDatagramKind, _ payload: Data) -> Bool {
    Self.invoke(id, kind == .cursor ? 4 : 5, payload) == 1
  }
  func acknowledge(ltrToken: UInt64, stream: UInt8) {}
  func requestRefresh(stream: UInt8, keyframe: Bool) {}
}
