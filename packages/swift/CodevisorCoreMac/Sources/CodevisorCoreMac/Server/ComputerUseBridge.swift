import AppKit
import ApplicationServices
import CodevisorCore
import ComputerUse
import Darwin
import Foundation
import ScreenCaptureKit

public final class ComputerUseBridge: @unchecked Sendable {
  public struct Configuration: Sendable {
    public let socketPath: String
    public let token: String
  }

  private let listenerQueue = DispatchQueue(
    label: "com.codevisor.computer-use.listener",
    qos: .userInitiated
  )
  private let clientQueue = DispatchQueue(
    label: "com.codevisor.computer-use.clients",
    qos: .userInitiated,
    attributes: .concurrent
  )
  private let supportDirectory: URL
  let screenSharing = NativeScreenSharingBridge()
  let recordings: ComputerUseRecordings
  private let hands = ComputerUseHands(watcher: ComputerUsePresentationWatcher())
  private let lock = NSLock()
  private var listener: Int32 = -1
  private var configuration: Configuration?

  public init(supportDirectory: URL = CodevisorAppVariant.serverDataDirectoryURL()) {
    self.supportDirectory = supportDirectory
    recordings = ComputerUseRecordings(
      directory: supportDirectory.appendingPathComponent("computer-use-recordings", isDirectory: true))
  }

  deinit {
    stop()
  }

  public func start() throws -> Configuration {
    lock.lock()
    defer { lock.unlock() }
    if let configuration { return configuration }

    try FileManager.default.createDirectory(
      at: supportDirectory,
      withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700]
    )
    let socketPath = Self.socketPath(supportDirectoryPath: supportDirectory.path)
    let tokenURL = supportDirectory.appendingPathComponent("computer-use-token")
    let token: String
    if let existing = try? String(contentsOf: tokenURL, encoding: .utf8)
      .trimmingCharacters(in: .whitespacesAndNewlines), !existing.isEmpty
    {
      token = existing
    } else {
      token = UUID().uuidString + UUID().uuidString
      try Data(token.utf8).write(to: tokenURL, options: .atomic)
      try FileManager.default.setAttributes(
        [.posixPermissions: 0o600],
        ofItemAtPath: tokenURL.path
      )
    }

    unlink(socketPath)
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard descriptor >= 0 else { throw POSIXError(.init(rawValue: errno) ?? .EIO) }
    do {
      try bindSocket(descriptor, path: socketPath)
      guard listen(descriptor, 8) == 0 else {
        throw POSIXError(.init(rawValue: errno) ?? .EIO)
      }
    } catch {
      Darwin.close(descriptor)
      unlink(socketPath)
      throw error
    }
    chmod(socketPath, 0o600)
    listener = descriptor
    let ready = Configuration(socketPath: socketPath, token: token)
    configuration = ready
    hands.startMonitoring()
    screenSharing.start()
    listenerQueue.async { [weak self] in self?.acceptLoop(descriptor, token: token) }
    return ready
  }

  public func stop() {
    lock.lock()
    let descriptor = listener
    listener = -1
    let socketPath = configuration?.socketPath
    configuration = nil
    lock.unlock()
    hands.forgetEverything()
    if descriptor >= 0 {
      shutdown(descriptor, SHUT_RDWR)
      Darwin.close(descriptor)
    }
    if let socketPath { unlink(socketPath) }
    ComputerUsePresentation.endAll()
    recordings.end()
    screenSharing.stop()
  }

  private func bindSocket(_ descriptor: Int32, path: String) throws {
    guard path.utf8.count < MemoryLayout.size(ofValue: sockaddr_un().sun_path) else {
      throw CocoaError(.fileWriteInvalidFileName)
    }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { bytes in
      bytes.initializeMemory(as: UInt8.self, repeating: 0)
      _ = path.utf8CString.withUnsafeBytes { source in
        source.copyBytes(to: bytes)
      }
    }
    let length = socklen_t(MemoryLayout<sa_family_t>.size + path.utf8.count + 1)
    let result = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        Darwin.bind(descriptor, $0, length)
      }
    }
    guard result == 0 else { throw POSIXError(.init(rawValue: errno) ?? .EIO) }
  }

  private func acceptLoop(_ descriptor: Int32, token: String) {
    while true {
      let client = accept(descriptor, nil, nil)
      if client < 0 { return }
      clientQueue.async { [weak self] in
        self?.serve(client, token: token)
        Darwin.close(client)
      }
    }
  }

  static func socketPath(supportDirectoryPath: String, userID: uid_t = getuid()) -> String {
    var hash: UInt32 = 2_166_136_261
    for byte in supportDirectoryPath.utf8 {
      hash ^= UInt32(byte)
      hash = hash &* 16_777_619
    }
    return "/tmp/codevisor-cu-\(userID)-\(String(hash, radix: 16)).sock"
  }

  private func release(sessionID: String) {
    hands.finishTurn(sessionID: sessionID)
    ComputerUsePresentation.end(sessionID: sessionID)
    recordings.end(sessionID: sessionID)
  }

  private func serve(_ descriptor: Int32, token: String) {
    var authenticated = false
    var activeSessionIDs = Set<String>()
    defer { activeSessionIDs.forEach(release) }
    var pending = Data()
    var bytes = [UInt8](repeating: 0, count: 16_384)
    while true {
      let count = recv(descriptor, &bytes, bytes.count, 0)
      if count <= 0 { return }
      pending.append(bytes, count: count)
      while let newline = pending.firstIndex(of: 0x0A) {
        let line = pending.prefix(upTo: newline)
        pending.removeSubrange(...newline)
        guard !line.isEmpty else { continue }
        let response: [String: Any]
        do {
          guard let message = try JSONSerialization.jsonObject(with: line) as? [String: Any]
          else { throw BridgeError("Invalid request") }
          let id = message["id"] as? String ?? ""
          if !authenticated {
            guard message["type"] as? String == "authenticate",
              message["token"] as? String == token
            else { throw BridgeError("Authentication failed") }
            authenticated = true
            response = ["id": id, "result": textResult("authenticated")]
          } else {
            if let sessionID = message["sessionId"] as? String, !sessionID.isEmpty {
              if message["type"] as? String == "closeSession" {
                activeSessionIDs.remove(sessionID)
              } else if message["type"] as? String == "tool" {
                activeSessionIDs.insert(sessionID)
              }
            }
            let budget = ComputerUseReadBudget(
              budgetMilliseconds: double(message["budgetMs"]),
              clientDisconnected: { computerUseClientDisconnected(descriptor) })
            response = ["id": id, "result": try handle(message, budget: budget)]
          }
        } catch {
          let object = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any]
          var failure: [String: Any] = [
            "id": object?["id"] as? String ?? "",
            "error": String(describing: error),
          ]
          if let code = (error as? BridgeError)?.code { failure["code"] = code }
          response = failure
        }
        guard let data = try? JSONSerialization.data(withJSONObject: response) else { return }
        writeAll(descriptor, data + Data([0x0A]))
      }
    }
  }

  func handle(_ message: [String: Any], budget: ComputerUseReadBudget = .unlimited) throws -> [String: Any] {
    let sessionID = message["sessionId"] as? String ?? ""
    switch message["type"] as? String {
    case "screenSharing": return try shareScreen(message)
    case "primeLocalNetwork": return LocalNetworkPrimer.reply()
    case "finishTurn":
      hands.finishTurn(sessionID: sessionID)
      ComputerUsePresentation.finishTurn(sessionID: sessionID)
      return textResult("turn finished")
    case "closeSession":
      hands.close(sessionID: sessionID)
      ComputerUsePresentation.end(sessionID: sessionID)
      recordings.end(sessionID: sessionID)
      return textResult("closed")
    case "tool": return try use(message, sessionID: sessionID, budget: budget)
    default: throw BridgeError("Unsupported helper request")
    }
  }

  private func shareScreen(_ message: [String: Any]) throws -> [String: Any] {
    guard let request = message["request"] as? [String: Any] else {
      throw BridgeError("Missing screen-sharing request.")
    }
    let data = try screenSharing.request(JSONSerialization.data(withJSONObject: request))
    guard let response = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw BridgeError("Invalid screen-sharing response.")
    }
    return response
  }

  private func use(
    _ message: [String: Any], sessionID: String, budget: ComputerUseReadBudget
  ) throws -> [String: Any] {
    guard let tool = message["tool"] as? String else { throw BridgeError("Unsupported helper request") }
    let arguments = message["arguments"] as? [String: Any] ?? [:]
    switch tool {
    case "list_recording_targets": return textResult(try json(recordings.targets().list))
    case "start_recording":
      return textResult(try json(recordings.start(sessionID: sessionID, arguments: arguments)))
    case "recording_status":
      return textResult(try json(recordings.status(sessionID: sessionID, id: arguments["recording_id"] as? String)))
    case "stop_recording":
      guard let id = arguments["recording_id"] as? String else { throw BridgeError("recording_id is required") }
      return textResult(try json(recordings.stop(sessionID: sessionID, id: id)))
    default:
      return try hands.use(
        tool, arguments: arguments, sessionID: sessionID, agentLabel: message["agentLabel"] as? String, budget: budget)
    }
  }
}

private struct ComputerUsePresentationWatcher: ComputerUseWatcher {
  func requireControlAllowed(sessionID: String, pid: pid_t, resuming: Bool) throws {
    try ComputerUsePresentation.requireControlAllowed(sessionID: sessionID, pid: pid, resuming: resuming)
  }

  func activate(_ control: ComputerUseControl) {
    ComputerUsePresentation.activate(
      sessionID: control.sessionID, agentLabel: control.agentLabel, appName: control.appName, pid: control.pid,
      windowID: control.windowID, windowFrame: control.windowFrame)
  }

  func moveCursor(sessionID: String, to point: CGPoint, pulse: Bool) {
    ComputerUsePresentation.moveCursor(sessionID: sessionID, to: point, pulse: pulse)
  }
}

private func writeAll(_ descriptor: Int32, _ data: Data) {
  data.withUnsafeBytes { bytes in
    guard var address = bytes.baseAddress else { return }
    var remaining = bytes.count
    while remaining > 0 {
      let count = Darwin.write(descriptor, address, remaining)
      if count <= 0 { return }
      remaining -= count
      address = address.advanced(by: count)
    }
  }
}
