import AppKit
import ScreenCaptureKit

public struct ComputerUseRecordingTargets {
  private let content: SCShareableContent

  public static func load() async throws -> Self {
    guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
      throw BridgeError("Enable Screen Recording for Codevisor in System Settings → Privacy & Security.")
    }
    return Self(
      content: try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false))
  }

  public var list: [String: Any] {
    ["windows": content.windows.compactMap(Self.entry), "displays": content.displays.map(Self.entry)]
  }

  public func window(_ id: CGWindowID) throws -> ComputerUseRecordingSource {
    guard let window = content.windows.first(where: { $0.windowID == id }),
      let owner = Self.recordableOwner(of: window)
    else { throw BridgeError(computerUseRecordingWindowGone) }
    return ComputerUseRecordingSource(
      filter: SCContentFilter(desktopIndependentWindow: window), size: window.frame.size,
      title: window.title.flatMap { $0.isEmpty ? nil : $0 } ?? owner.applicationName,
      app: owner.applicationName, subject: .window(id, pid: owner.processID))
  }

  public func display(_ id: CGDirectDisplayID) throws -> ComputerUseRecordingSource {
    guard let display = content.displays.first(where: { $0.displayID == id }) else {
      throw BridgeError("The recording display is unavailable. Call list_recording_targets again.")
    }
    return ComputerUseRecordingSource(
      filter: SCContentFilter(
        display: display, excludingApplications: content.applications.filter(Self.isProtected),
        exceptingWindows: []),
      size: CGSize(width: display.width, height: display.height),
      title: "Display \(id)", app: "Display \(id)", subject: .display)
  }

  private static func isProtected(_ app: SCRunningApplication) -> Bool {
    computerUseApplicationIsProtected(
      ComputerUseApplicationIdentity(id: app.bundleIdentifier, displayName: app.applicationName, path: ""))
  }

  private static func recordableOwner(of window: SCWindow) -> SCRunningApplication? {
    guard window.windowLayer == 0, let owner = window.owningApplication, !isProtected(owner) else { return nil }
    return owner
  }

  private static func entry(_ window: SCWindow) -> [String: Any]? {
    guard let owner = recordableOwner(of: window),
      window.isOnScreen || computerUseWindowIsOnAnySpace(window.windowID)
    else { return nil }
    let visibility = ComputerUseWindowVisibility.current(windowID: window.windowID, pid: owner.processID)
    return [
      "windowId": window.windowID, "title": window.title ?? "", "app": owner.bundleIdentifier,
      "appName": owner.applicationName, "width": window.frame.width, "height": window.frame.height,
      "onScreen": window.isOnScreen, "visibility": visibility.rawValue,
    ]
  }

  private static func entry(_ display: SCDisplay) -> [String: Any] {
    [
      "displayId": display.displayID, "width": display.width, "height": display.height,
      "isMain": display.displayID == CGMainDisplayID(), "x": display.frame.minX, "y": display.frame.minY,
    ]
  }
}

public struct ComputerUseRecordingSource: @unchecked Sendable {
  enum Subject { case window(CGWindowID, pid: pid_t), display }

  public let filter: SCContentFilter
  public let size: CGSize
  public let title: String
  public let app: String
  let subject: Subject

  public var pid: pid_t? {
    switch subject {
    case .window(_, let pid): pid
    case .display: nil
    }
  }

  public func reasonForNoPicture() -> String? {
    guard case .window(let id, let pid) = subject else { return nil }
    return computerUseUnrecordableReason(.current(windowID: id, pid: pid), appName: app)
  }
}

let computerUseRecordingWindowGone = "The recording window is unavailable. Call list_recording_targets again."

func computerUseUnrecordableReason(_ visibility: ComputerUseWindowVisibility, appName: String) -> String {
  switch visibility {
  case .minimized:
    "The window is minimized, so macOS has no picture of it to record. Restore it with windowAction, then start the recording again."
  case .appHidden:
    "\(appName) is hidden, so macOS has no picture of its window to record. Ask the person to show it, or record the display."
  case .closed: computerUseRecordingWindowGone
  case .visible, .otherSpace:
    "macOS sends no picture of this window. Raise it with windowAction, then start the recording again, or record the display."
  }
}
