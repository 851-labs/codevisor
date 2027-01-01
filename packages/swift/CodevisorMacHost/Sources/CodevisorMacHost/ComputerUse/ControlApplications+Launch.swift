import AppKit
import ApplicationServices

extension ControlApplications {
  private struct Installed: Decodable {
    let path: String
    let id: String
    let name: String
    let base: String
  }

  private static func identity(_ url: URL) -> [String: String]? {
    guard let bundle = Bundle(url: url), let info = bundle.infoDictionary,
      info["CFBundlePackageType"] as? String == "APPL",
      info["LSBackgroundOnly"] as? Bool != true, info["LSUIElement"] as? Bool != true
    else { return nil }
    let base = url.deletingPathExtension().lastPathComponent
    let name = info["CFBundleDisplayName"] as? String ?? info["CFBundleName"] as? String ?? base
    let id = bundle.bundleIdentifier ?? url.path
    guard !protected(name, id, url.path) else { return nil }
    return ["name": name, "id": id, "path": url.path, "base": base]
  }

  static func available(_ ticket: UInt64) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard AXIsProcessTrusted() else { captureReply(ticket, "denied"); return }
      captureReply(ticket, "installed", ["apps": installed().compactMap(identity)])
    }
  }

  static func launch(_ ticket: UInt64, _ data: Data) {
    guard AXIsProcessTrusted() else { captureReply(ticket, "denied"); return }
    guard let app = try? JSONDecoder().decode(Installed.self, from: data),
      app.path.hasPrefix("/"),
      identity(URL(fileURLWithPath: app.path)) == ["name": app.name, "id": app.id, "path": app.path, "base": app.base]
    else {
      captureReply(ticket, "failed", ["message": "The selected application changed."])
      return
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = false
    configuration.createsNewApplicationInstance = false
    NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: app.path), configuration: configuration) {
      running, error in
      guard let running, error == nil, !running.isTerminated,
        running.bundleURL?.path == app.path, (running.bundleIdentifier ?? app.path) == app.id,
        !protected(running.localizedName ?? app.name, app.id, app.path)
      else {
        captureReply(ticket, "failed", ["message": "Could not open the selected application."])
        return
      }
      waitForWindow(ticket, running.processIdentifier, app, 30)
    }
  }

  private static func waitForWindow(_ ticket: UInt64, _ pid: pid_t, _ app: Installed, _ attempts: Int) {
    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .milliseconds(100)) {
      guard AXIsProcessTrusted() else { captureReply(ticket, "denied"); return }
      guard let running = NSRunningApplication(processIdentifier: pid), !running.isTerminated,
        running.bundleURL?.path == app.path, (running.bundleIdentifier ?? app.path) == app.id
      else { captureReply(ticket, "failed", ["message": "The application closed."]); return }
      let root = AXUIElementCreateApplication(pid)
      AXUIElementSetMessagingTimeout(root, 0.1)
      if let windows = ControlWindow.attribute(root, kAXWindowsAttribute) as? [AXUIElement], !windows.isEmpty {
        captureReply(
          ticket, "launched", ["pid": pid, "id": app.id, "name": app.name, "path": app.path, "base": app.base])
      } else if attempts > 1 {
        waitForWindow(ticket, pid, app, attempts - 1)
      } else {
        captureReply(ticket, "failed", ["message": "The application opened without an accessible window."])
      }
    }
  }
}
