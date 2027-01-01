import AppKit
import ApplicationServices

enum ControlApplications {
  static func list(_ ticket: UInt64) {
    DispatchQueue.global(qos: .userInitiated).async {
      var apps: [String: [String: Any]] = [:]
      for url in installed() {
        guard let bundle = Bundle(url: url), let info = bundle.infoDictionary,
          info["LSBackgroundOnly"] as? Bool != true, info["LSUIElement"] as? Bool != true
        else { continue }
        let name =
          info["CFBundleDisplayName"] as? String ?? info["CFBundleName"] as? String
          ?? url.deletingPathExtension().lastPathComponent
        let id = bundle.bundleIdentifier ?? url.path
        apps[id.lowercased()] = ["id": id, "displayName": name, "isRunning": false]
      }
      for app in running() {
        let id = app.bundleIdentifier ?? app.bundleURL?.path ?? String(app.processIdentifier)
        apps[id.lowercased()] = ["id": id, "displayName": app.localizedName ?? id, "isRunning": true]
      }
      let sorted = apps.values.sorted {
        ($0["displayName"] as? String ?? "").localizedCaseInsensitiveCompare($1["displayName"] as? String ?? "")
          == .orderedAscending
      }
      captureReply(ticket, "apps", ["apps": sorted])
    }
  }

  private static func installed() -> [URL] {
    let roots = [
      "/Applications", "/System/Applications", "/System/Library/CoreServices/Applications",
      FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path,
    ]
    var apps: [URL] = []
    for path in roots {
      guard
        let enumerator = FileManager.default.enumerator(
          at: URL(fileURLWithPath: path), includingPropertiesForKeys: nil,
          options: [.skipsHiddenFiles, .skipsPackageDescendants])
      else { continue }
      for case let url as URL in enumerator where url.pathExtension.lowercased() == "app" { apps.append(url) }
    }
    return apps
  }

  private static func running() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter { !$0.isTerminated && $0.activationPolicy == .regular }
  }

  static func protected(_ name: String, _ id: String, _ path: String) -> Bool {
    let identity = (name + id + path).lowercased().replacingOccurrences(of: " ", with: "")
    let privateApps = [
      "1password", "com.agilebits", "bitwarden", "lastpass", "dashlane", "keeper", "keychainaccess",
      "com.apple.passwords",
    ]
    return privateApps.contains(where: identity.contains)
  }

  static func candidates(_ ticket: UInt64) {
    guard AXIsProcessTrusted() else {
      captureReply(ticket, "denied")
      return
    }
    let apps = running().compactMap { app -> [String: Any]? in
      let path = app.bundleURL?.path ?? ""
      let id = app.bundleIdentifier ?? path
      let name = app.localizedName ?? id
      guard !protected(name, id, path) else { return nil }
      return [
        "pid": app.processIdentifier, "id": id, "name": name, "path": path,
        "base": app.bundleURL?.deletingPathExtension().lastPathComponent ?? "",
      ]
    }
    captureReply(ticket, "candidates", ["apps": apps])
  }
}
