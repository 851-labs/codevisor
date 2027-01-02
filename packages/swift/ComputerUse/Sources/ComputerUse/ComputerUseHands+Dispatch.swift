import AppKit
import ApplicationServices
import Foundation

extension ComputerUseHands {
  public func use(
    _ tool: String, arguments: [String: Any], sessionID: String, agentLabel: String?,
    budget: ComputerUseReadBudget = .unlimited
  ) throws -> [String: Any] {
    if tool == "list_apps" { return try listApps() }
    guard let appName = arguments["app"] as? String else {
      throw BridgeError("app is required")
    }
    let requestedWindowID = (arguments["windowId"] ?? arguments["window_id"])
      .flatMap { int($0) }
      .map { CGWindowID($0) }
    switch tool {
    case "get_app_state":
      return try appState(
        sessionID: sessionID, agentLabel: agentLabel, app: appName, requestedWindowID: requestedWindowID,
        options: arguments, budget: budget)
    case "find":
      return try findElements(
        sessionID: sessionID, agentLabel: agentLabel, app: appName, requestedWindowID: requestedWindowID,
        options: arguments, budget: budget)
    case "await_change":
      try requireAccessibility()
      let app = try resolveApp(appName, launchIfNeeded: false)
      let timeout = (double(arguments["timeout_ms"]) ?? 500) / 1_000
      return textResult(try json(awaitChange(pid: app.processIdentifier, timeout: timeout)))
    default:
      return try act(
        tool, arguments: arguments, sessionID: sessionID, agentLabel: agentLabel, appName: appName,
        requestedWindowID: requestedWindowID, budget: budget)
    }
  }

  private func act(
    _ tool: String, arguments: [String: Any], sessionID: String, agentLabel: String?, appName: String,
    requestedWindowID: CGWindowID?, budget: ComputerUseReadBudget
  ) throws -> [String: Any] {
    _ = try deliveryMode(arguments)
    try requireAccessibility()
    let app = try resolveApp(appName, launchIfNeeded: false)
    let pid = app.processIdentifier
    try watcher.requireControlAllowed(sessionID: sessionID, pid: pid, resuming: false)
    let application = AXUIElementCreateApplication(pid)
    if let requestedWindowID {
      try selectSessionWindow(sessionID: sessionID, application: application, requestedWindowID: requestedWindowID)
    }
    let addressesProcess = tool == "press_key" || tool == "type_text"
    let resolvedWindow: (element: AXUIElement, windowID: CGWindowID?)?
    do {
      resolvedWindow = try sessionWindow(sessionID: sessionID, application: application, pid: pid)
    } catch let error as ComputerUseNoWindow {
      guard addressesProcess else { throw error }
      resolvedWindow = nil
    }
    ComputerUseSyntheticActivation.shared.hold(
      app: app, sessionID: sessionID, windowID: resolvedWindow?.windowID,
      forKeyboard: ["press_key", "type_text", "paste_text"].contains(tool))
    defer {
      lock.withLock {
        lastActionUptimes[computerUseAppScope(sessionID, pid)] = ProcessInfo.processInfo.systemUptime
      }
    }
    let consent = ComputerUseConsent(renew: consent(sessionID: sessionID, pid: pid, budget: budget))
    return try ComputerUseConsent.$current.withValue(consent) {
      guard let resolvedWindow else {
        return try handleWindowlessKeyboardTool(
          tool: tool, arguments: arguments, sessionID: sessionID, agentLabel: agentLabel, appName: appName, app: app)
      }
      return try handleWindowedTool(
        tool: tool, arguments: arguments, sessionID: sessionID, agentLabel: agentLabel, appName: appName, app: app,
        application: application, window: resolvedWindow.element, windowID: resolvedWindow.windowID)
    }
  }

  func consent(
    sessionID: String, pid: pid_t, budget: ComputerUseReadBudget
  ) -> @Sendable () throws -> Void {
    { [self] in
      try watcher.requireControlAllowed(sessionID: sessionID, pid: pid, resuming: false)
      if kill(pid, 0) != 0, errno == ESRCH { throw BridgeError("The app quit before this action was finished.") }
      if budget.isExhausted { throw BridgeError("The agent stopped waiting for this action, so it ended early.") }
      try requireAccessibility()
    }
  }

  private func handleWindowlessKeyboardTool(
    tool: String,
    arguments: [String: Any],
    sessionID: String,
    agentLabel: String?,
    appName: String,
    app: NSRunningApplication
  ) throws -> [String: Any] {
    let mode = try deliveryMode(arguments)
    return try performWithDelivery(app: app, window: nil, windowID: nil, mode: mode, sessionID: sessionID) {
      if mode == "foreground" {
        try ComputerUseForeground.shared.check(pid: app.processIdentifier, requireFocus: false)
        _ = app.activate(options: [.activateAllWindows])
        for _ in 0..<10 where NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
          try ComputerUseForeground.shared.check(pid: app.processIdentifier, requireFocus: false)
          Thread.sleep(forTimeInterval: 0.05)
        }
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
          throw BridgeError("Unable to bring the app forward for keyboard input")
        }
      }
      switch tool {
      case "press_key":
        let keys = (arguments["keys"] as? [String]) ?? (arguments["key"] as? String).map { [$0] } ?? []
        guard !keys.isEmpty, keys.count <= 32, arguments["keys"] == nil || arguments["key"] == nil else {
          throw BridgeError("Supply key or a sequence of 1–32 keys.")
        }
        for key in keys { try validateKey(key) }
        for key in keys { try keyPress(key, pid: app.processIdentifier, global: mode == "foreground") }
      case "type_text":
        guard let text = arguments["text"] as? String else { throw BridgeError("text is required") }
        try typeText(text, pid: app.processIdentifier, global: mode == "foreground")
      default:
        throw BridgeError("The app has no accessible window")
      }
      return textResult(
        try json(
          actionResultMetadata(
            kind: tool, path: mode == "foreground" ? "cgevent_global" : "cgevent_pid", deliveryMode: mode
          )))
    }
  }
}
