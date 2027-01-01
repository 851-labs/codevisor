import AppKit
import ApplicationServices
import Foundation

nonisolated(unsafe) private let computerUseChangeNotifications: [CFString] = [
  kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification,
  kAXWindowCreatedNotification, kAXWindowMiniaturizedNotification, kAXWindowDeminiaturizedNotification,
  kAXUIElementDestroyedNotification, kAXCreatedNotification, kAXValueChangedNotification,
  kAXTitleChangedNotification, kAXSelectedChildrenChangedNotification, kAXSelectedRowsChangedNotification,
  kAXSelectedTextChangedNotification, kAXRowCountChangedNotification, kAXRowExpandedNotification,
  kAXRowCollapsedNotification, kAXMenuOpenedNotification, kAXMenuClosedNotification, kAXLayoutChangedNotification,
  "AXSheetCreated",
].map { $0 as CFString }

struct ControlChange: Decodable {
  private final class Signal {
    var first: String?
  }

  let pid: pid_t
  let path: String
  let seconds: TimeInterval

  static func run(_ ticket: UInt64, _ data: Data) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard AXIsProcessTrusted() else { captureReply(ticket, "denied"); return }
      guard let query = try? JSONDecoder().decode(Self.self, from: data),
        let app = NSRunningApplication(processIdentifier: query.pid),
        !app.isTerminated, (app.bundleURL?.path ?? "") == query.path,
        !ControlApplications.protected(app.localizedName ?? "", app.bundleIdentifier ?? "", query.path)
      else {
        captureReply(ticket, "failed", ["message": "The selected application is unavailable."])
        return
      }
      let signal = Signal()
      let supported = query.observe(signal)
      if !supported { Thread.sleep(forTimeInterval: min(query.seconds, 0.2)) }
      var result: [String: Any] = ["supported": supported, "changed": signal.first != nil]
      if let notification = signal.first { result["notification"] = notification }
      captureReply(ticket, "change", result)
    }
  }

  private func observe(_ signal: Signal) -> Bool {
    guard pid != ProcessInfo.processInfo.processIdentifier else { return false }
    var observer: AXObserver?
    let callback: AXObserverCallback = { _, _, notification, context in
      guard let context else { return }
      let signal = Unmanaged<Signal>.fromOpaque(context).takeUnretainedValue()
      if signal.first == nil { signal.first = notification as String }
    }
    guard AXObserverCreate(pid, callback, &observer) == .success, let observer else { return false }
    let application = AXUIElementCreateApplication(pid)
    let context = Unmanaged.passUnretained(signal).toOpaque()
    let registered = computerUseChangeNotifications.filter {
      AXObserverAddNotification(observer, application, $0, context) == .success
    }
    guard !registered.isEmpty else { return false }
    let source = AXObserverGetRunLoopSource(observer)
    let loop = CFRunLoopGetCurrent()
    CFRunLoopAddSource(loop, source, .defaultMode)
    defer {
      CFRunLoopRemoveSource(loop, source, .defaultMode)
      for name in registered { AXObserverRemoveNotification(observer, application, name) }
      withExtendedLifetime(signal) {}
    }
    let deadline = ProcessInfo.processInfo.systemUptime + seconds
    while signal.first == nil {
      let remaining = deadline - ProcessInfo.processInfo.systemUptime
      guard remaining > 0 else { break }
      CFRunLoopRunInMode(.defaultMode, remaining, true)
    }
    return true
  }
}
