import AppKit
import SwiftUI

final class MainWindowOpener {
  static let shared = MainWindowOpener()

  private var openWindow: OpenWindowAction?

  func register(_ openWindow: OpenWindowAction) {
    self.openWindow = openWindow
  }

  func show() {
    NSApp.activate()
    guard let window = Self.openMainWindow() else {
      openWindow?(id: MainWindowScene.id)
      return
    }

    window.deminiaturize(nil)
    window.makeKeyAndOrderFront(nil)
  }

  private static func openMainWindow() -> NSWindow? {
    NSApp.windows.first { window in
      (window.isVisible || window.isMiniaturized) && window.identifier?.rawValue.hasPrefix(MainWindowScene.id) == true
    }
  }
}
