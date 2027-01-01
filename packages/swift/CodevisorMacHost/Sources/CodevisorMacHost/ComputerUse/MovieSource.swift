import AppKit
import ScreenCaptureKit

@MainActor
struct MovieSource {
  let filter: SCContentFilter
  let size: CGSize
  let title: String
  let app: String
  let pid: pid_t?

  static func available() async throws -> SCShareableContent {
    guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
      throw MacHostFailure("Enable Screen Recording for Codevisor in System Settings → Privacy & Security.")
    }
    return try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
  }

  private static func protected(_ app: SCRunningApplication) -> Bool {
    let identity = (app.applicationName + app.bundleIdentifier).lowercased().replacingOccurrences(of: " ", with: "")
    let privateApps = [
      "1password", "com.agilebits", "bitwarden", "lastpass", "dashlane", "keeper", "keychainaccess",
      "com.apple.passwords",
    ]
    return privateApps.contains(where: identity.contains)
  }

  private static func allowed(_ window: SCWindow) -> Bool {
    guard window.windowLayer == 0, let owner = window.owningApplication else { return false }
    return !protected(owner)
  }

  static func targets(_ content: SCShareableContent) -> [String: Any] {
    let windows = content.windows.filter { allowed($0) }.map { window in
      [
        "windowId": window.windowID, "title": window.title ?? "",
        "app": window.owningApplication?.bundleIdentifier ?? "",
        "appName": window.owningApplication?.applicationName ?? "", "width": window.frame.width,
        "height": window.frame.height, "onScreen": window.isOnScreen,
      ] as [String: Any]
    }
    let displays = content.displays.map { display in
      [
        "displayId": display.displayID, "width": display.width, "height": display.height,
        "isMain": display.displayID == CGMainDisplayID(), "x": display.frame.minX, "y": display.frame.minY,
      ] as [String: Any]
    }
    return ["windows": windows, "displays": displays]
  }

  init(content: SCShareableContent, windowID: CGWindowID) throws {
    guard let window = content.windows.first(where: { $0.windowID == windowID }),
      Self.allowed(window), let owner = window.owningApplication
    else {
      throw MacHostFailure("The recording window is unavailable. Call list_recording_targets again.")
    }
    filter = SCContentFilter(desktopIndependentWindow: window)
    size = window.frame.size
    title = window.title.flatMap { $0.isEmpty ? nil : $0 } ?? owner.applicationName
    pid = owner.processID
    app = owner.applicationName
  }

  init(content: SCShareableContent, displayID: CGDirectDisplayID) throws {
    guard let display = content.displays.first(where: { $0.displayID == displayID }) else {
      throw MacHostFailure("The recording display is unavailable. Call list_recording_targets again.")
    }
    let excluded = content.applications.filter { Self.protected($0) }
    filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
    size = CGSize(width: display.width, height: display.height)
    title = "Display \(displayID)"
    pid = nil
    app = title
  }
}
