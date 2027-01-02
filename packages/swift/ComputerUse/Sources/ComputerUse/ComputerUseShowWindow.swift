import AppKit
import ApplicationServices

@MainActor
public func computerUseShowWindow(_ windowID: CGWindowID, of pid: pid_t) {
  guard let app = NSRunningApplication(processIdentifier: pid) else { return }
  if NSApp.isActive { NSApp.yieldActivation(to: app) }
  app.activate()

  let application = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(application, 0.3)
  let window = elementsAttribute(application, kAXWindowsAttribute).first { computerUseWindowID(for: $0) == windowID }
  if let window { AXUIElementPerformAction(window, kAXRaiseAction as CFString) }
}
