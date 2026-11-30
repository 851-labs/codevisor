import AppKit

final class MenuBarDockIcon {
  private var observers: [NSObjectProtocol] = []

  func start() {
    NSApp.setActivationPolicy(.accessory)
    observers = [
      observe(NSWindow.didChangeOcclusionStateNotification),
      observe(NSWindow.didBecomeKeyNotification),
      observe(NSWindow.willCloseNotification),
      observe(NSApplication.didBecomeActiveNotification),
    ]
  }

  private func observe(_ name: Notification.Name) -> NSObjectProtocol {
    NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { notification in
      let closing = Self.closingWindow(notification)
      MainActor.assumeIsolated { Self.update(closing: closing) }
    }
  }

  private nonisolated static func closingWindow(_ notification: Notification) -> ObjectIdentifier? {
    guard notification.name == NSWindow.willCloseNotification, let object = notification.object else { return nil }

    return ObjectIdentifier(object as AnyObject)
  }

  private static func update(closing: ObjectIdentifier?) {
    let policy: NSApplication.ActivationPolicy = hasAppWindow(excluding: closing) ? .regular : .accessory
    guard NSApp.activationPolicy() != policy else { return }

    NSApp.setActivationPolicy(policy)
  }

  private static func hasAppWindow(excluding closing: ObjectIdentifier?) -> Bool {
    NSApp.windows.contains { window in
      ObjectIdentifier(window) != closing && isAppWindow(window)
    }
  }

  private static func isAppWindow(_ window: NSWindow) -> Bool {
    (window.isVisible || window.isMiniaturized) && window.styleMask.contains(.titled) && !(window is NSPanel)
  }
}
