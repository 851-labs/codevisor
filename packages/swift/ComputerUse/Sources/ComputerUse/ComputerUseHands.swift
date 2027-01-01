import AppKit
import ApplicationServices
import Foundation
import os

public struct ComputerUseControl: Sendable {
  public let sessionID: String
  public let agentLabel: String?
  public let appName: String
  public let pid: pid_t
  public let windowID: CGWindowID?
  public let windowFrame: CGRect
}

public protocol ComputerUseWatcher: Sendable {
  func requireControlAllowed(sessionID: String, pid: pid_t, resuming: Bool) throws
  func activate(_ control: ComputerUseControl)
  func moveCursor(sessionID: String, to point: CGPoint, pulse: Bool)
}

let computerUseLog = Logger(subsystem: "com.851labs.codevisor", category: "computer-use")

public final class ComputerUseHands: @unchecked Sendable {
  struct ElementRecord {
    let element: AXUIElement
    let frame: CGRect?
    var identity: String = ""
  }

  struct SnapshotRecord {
    let elements: [String: ElementRecord]
    let pid: pid_t
    let windowID: CGWindowID?
    let windowFrame: CGRect?
    let screenshotPixelSize: CGSize?
    let createdAt: UInt64
    let text: String
    let view: String
  }

  let watcher: any ComputerUseWatcher
  let lock = NSLock()
  var snapshots: [String: [String: SnapshotRecord]] = [:]
  var latestSnapshotIDs: [String: String] = [:]
  var windowIDBySession: [String: CGWindowID] = [:]
  var nextElementIndices: [String: Int] = [:]
  var flippedContentWindows: [CGWindowID: Bool] = [:]
  var lastActionUptimes: [String: TimeInterval] = [:]

  public init(watcher: any ComputerUseWatcher) {
    self.watcher = watcher
  }

  public func startMonitoring() {
    ComputerUseForeground.shared.startMonitoring()
  }

  public func finishTurn(sessionID: String) {
    ComputerUseSyntheticActivation.shared.release(sessionID: sessionID)
    ComputerUseForeground.shared.cancel(sessionID: sessionID)
  }

  public func close(sessionID: String) {
    finishTurn(sessionID: sessionID)
    lock.withLock {
      _ = snapshots.removeValue(forKey: sessionID)
      latestSnapshotIDs = latestSnapshotIDs.filter { !$0.key.hasPrefix(sessionID + ":app:") }
      windowIDBySession = windowIDBySession.filter { !$0.key.hasPrefix(sessionID + ":app:") }
      lastActionUptimes = lastActionUptimes.filter { !$0.key.hasPrefix(sessionID + ":app:") }
      nextElementIndices.removeValue(forKey: sessionID)
    }
  }

  public func forgetEverything() {
    lock.withLock {
      snapshots.removeAll()
      latestSnapshotIDs.removeAll()
      windowIDBySession.removeAll()
      nextElementIndices.removeAll()
    }
  }

  func activatePresentation(
    sessionID: String,
    agentLabel: String?,
    app: NSRunningApplication,
    window: AXUIElement,
    windowID: CGWindowID?
  ) {
    guard let windowFrame = frame(of: window) else { return }
    watcher.activate(
      ComputerUseControl(
        sessionID: sessionID,
        agentLabel: agentLabel,
        appName: app.localizedName ?? app.bundleIdentifier ?? "App",
        pid: app.processIdentifier,
        windowID: windowID,
        windowFrame: windowFrame
      ))
  }

  func requireAccessibility() throws {
    if AXIsProcessTrusted() { return }
    throw BridgeError(
      "Enable Codevisor in System Settings → Privacy & Security → Accessibility",
      code: "accessibilityRequired"
    )
  }
}
