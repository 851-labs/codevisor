import AppKit
import ComputerUse
import Foundation
import ScreenCaptureKit

final class ComputerUseRecordings: @unchecked Sendable {
  let directory: URL
  private let lock = NSLock()
  private var entries: [String: ComputerUseRecording] = [:]
  private var startingSessions: [String: UUID] = [:]

  init(directory: URL) { self.directory = directory }

  func targets() throws -> ComputerUseRecordingTargets {
    let result = ComputerUseRecordingResult<ComputerUseRecordingTargets>()
    Task {
      do { result.complete(.success(try await .load())) } catch { result.complete(.failure(error)) }
    }
    return try result.wait()
  }

  func start(sessionID: String, arguments: [String: Any]) throws -> [String: Any] {
    guard !sessionID.isEmpty else { throw BridgeError("A session is required to record.") }
    let options = try ComputerUseRecordingOptions(arguments)
    let reservation = UUID()
    try lock.withLock {
      guard startingSessions[sessionID] == nil,
        !entries.values.contains(where: { $0.sessionID == sessionID && !$0.isFinished })
      else {
        throw BridgeError("This session already has an active recording. Use recording_status and stop it first.")
      }
      startingSessions[sessionID] = reservation
    }
    defer {
      lock.withLock {
        if startingSessions[sessionID] == reservation { startingSessions.removeValue(forKey: sessionID) }
      }
    }
    let targets = try targets()
    let source: ComputerUseRecordingSource
    let target: [String: Any]
    switch (options.windowID, options.displayID) {
    case (let id?, nil):
      source = try targets.window(id)
      if let pid = source.pid {
        try ComputerUsePresentation.requireControlAllowed(sessionID: sessionID, pid: pid)
      }
      target = ["kind": "window", "windowId": id, "title": source.title]
    case (nil, let id?):
      source = try targets.display(id)
      target = ["kind": "display", "displayId": id, "title": source.title]
    default: throw BridgeError("Expected one recording target.")
    }
    let size = try computerUseRecordingSize(
      points: source.size, pointPixelScale: CGFloat(source.filter.pointPixelScale),
      maximumDimension: options.maximumDimension
    )
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let recording = ComputerUseRecording(
      sessionID: sessionID, target: target, options: options, size: size, directory: directory)
    try lock.withLock {
      guard startingSessions[sessionID] == reservation else {
        throw BridgeError("Recording cancelled because the session closed.")
      }
      let completed = entries.values.filter { $0.sessionID == sessionID && $0.isFinished }
      for old in completed.prefix(max(0, completed.count - 19)) { entries.removeValue(forKey: old.id) }
      entries[recording.id] = recording
    }
    do { try recording.start(source) } catch { recording.fail(error); throw error }
    return recording.metadata()
  }

  func status(sessionID: String, id: String?) throws -> [String: Any] {
    if let id { return try recording(sessionID: sessionID, id: id).metadata() }
    let records = lock.withLock { entries.values.filter { $0.sessionID == sessionID } }
    return ["recordings": records.sorted { $0.id < $1.id }.map { $0.metadata() }]
  }

  func stop(sessionID: String, id: String) throws -> [String: Any] {
    let recording = try recording(sessionID: sessionID, id: id)
    try recording.stop()
    return recording.metadata()
  }

  private func recording(sessionID: String, id: String) throws -> ComputerUseRecording {
    guard let recording = lock.withLock({ entries[id] }), recording.sessionID == sessionID else {
      throw BridgeError("Unknown recording in this session. Use recording_status to list its recordings.")
    }
    return recording
  }

  func end(sessionID: String? = nil) {
    let active = lock.withLock {
      if let sessionID { startingSessions.removeValue(forKey: sessionID) } else { startingSessions.removeAll() }
      return entries.values.filter { (sessionID == nil || $0.sessionID == sessionID) && !$0.isFinished }
    }
    for recording in active {
      DispatchQueue.global(qos: .utility).async { try? recording.stop(reason: "session_closed") }
    }
  }
}
