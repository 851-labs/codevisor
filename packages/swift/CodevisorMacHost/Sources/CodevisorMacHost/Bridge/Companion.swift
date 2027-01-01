import Dispatch
import Foundation

#if canImport(Darwin)
  import Darwin
#else
  import Glibc
#endif

final class Companion: @unchecked Sendable {
  static let shared = Companion()
  let serial = DispatchQueue(label: "codevisor.mac-host.bridge")
  private let computer = BridgeWake()
  private let screens = BridgeWake()

  func wake(_ lane: BridgeLane) -> BridgeWake {
    lane == .computerUse ? computer : screens
  }

  private var listener: (BridgeSocket, DispatchSourceRead)?
  private var peers: [UInt64: BridgePeer] = [:]
  private var nextPeer: UInt64 = 1
  private var queue = BridgeQueue()

  func start(directory: String) -> Bool {
    if let (socket, _) = listener { return socket.path == BridgeSocket.path(for: directory) }
    guard let socket = try? BridgeSocket(directory: directory) else { return false }
    let source = DispatchSource.makeReadSource(fileDescriptor: socket.fd, queue: serial)
    source.setEventHandler { [weak self] in self?.acceptOne(socket) }
    source.setCancelHandler { close(socket.fd) }
    listener = (socket, source)
    for lane in BridgeLane.allCases { wake(lane).start() }
    source.activate()
    return true
  }

  private func acceptOne(_ socket: BridgeSocket) {
    guard listener?.0.fd == socket.fd else { return }
    let fd = accept(socket.fd, nil, nil)
    guard fd >= 0 else { return }
    guard peers.count < 32, BridgeSocket.configure(fd) else {
      close(fd)
      return
    }
    #if canImport(Darwin)
      var uid = uid_t()
      var gid = gid_t()
      var yes: Int32 = 1
      guard getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes))) == 0
      else {
        close(fd)
        return
      }
    #endif
    let key = nextPeer
    nextPeer += 1
    let peer = BridgePeer(fd: fd, queue: serial)
    peers[key] = peer
    peer.start { [weak self] in
      self?.read(key)
    } onFailure: { [weak self] in
      self?.drop(key)
    }
    serial.asyncAfter(deadline: .now() + 5) { [weak self] in
      if self?.peers[key]?.authenticated == false { self?.drop(key) }
    }
  }

  func stop() {
    guard let (socket, source) = listener else { return }
    listener = nil
    source.cancel()
    for key in Array(peers.keys) { drop(key) }
    for lane in BridgeLane.allCases { wake(lane).stop() }
    socket.remove()
  }

  private func drop(_ key: UInt64) {
    guard let peer = peers.removeValue(forKey: key) else { return }
    peer.closePeer()
    queue.disconnected(key, lanes: peer.lanes)
    for lane in peer.lanes { wake(lane).signal() }
  }

  private func read(_ key: UInt64) {
    guard let peer = peers[key], let (socket, _) = listener else { return }
    guard peer.receive() else { return drop(key) }
    while let end = peer.input.firstIndex(of: 10) {
      let data = Data(peer.input[..<end])
      peer.input.removeSubrange(...end)
      if data.isEmpty { continue }
      guard data.count <= 8 * 1024 * 1024,
        let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let id = message["id"] as? String, id.utf8.count <= 256, let kind = message["type"] as? String
      else { return drop(key) }
      if !peer.authenticated {
        guard kind == "authenticate", message["token"] as? String == socket.token else { return drop(key) }
        peer.authenticated = true
        let result = ["content": [["type": "text", "text": "authenticated"]]]
        guard peer.write(["id": id, "result": result]) else { return drop(key) }
      } else {
        guard kind != "authenticate" else { return drop(key) }
        let lane: BridgeLane = kind == "screenSharing" ? .screenSharing : .computerUse
        if queue.enqueue(data, peer: key, id: id, lane: lane) {
          peer.lanes.insert(lane)
          wake(lane).signal()
        } else if !peer.write(["id": id, "error": "The Mac app is busy."]) {
          return drop(key)
        }
      }
    }
    if peer.input.count > (peer.authenticated ? 8 * 1024 * 1024 : 8192) { drop(key) }
  }

  func take(_ lane: BridgeLane, into output: UnsafeMutableRawBufferPointer) -> UInt64 {
    queue.take(lane, into: output)
  }

  func reply(_ ticket: UInt64, data: Data, failed: Bool) -> Bool {
    guard let request = queue.finish(ticket), let peer = peers[request.peer] else { return false }
    var response: [String: Any] = ["id": request.id]
    let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    if failed, let failure = value as? [String: Any], let message = failure["message"] as? String {
      response["error"] = message
      if let code = failure["code"] as? String, !code.isEmpty { response["code"] = code }
    } else if !failed, let value {
      response["result"] = value
    } else {
      response["error"] = "Invalid Mac host response."
    }
    if peer.write(response) { return true }
    drop(request.peer)
    return false
  }
}
