#if DEBUG
  import AppKit
  import ObjectiveC

  @MainActor
  enum ReferenceWindows {
    private static let behindOthers = Int(CGWindowLevelForKey(.desktopIconWindow)) + 1

    static func stayBehind() {
      NSApplication.shared.setActivationPolicy(.accessory)
      if ReferenceRun.current?.isInactive != true { lookActive() }
      let isVisible: @convention(block) (AnyObject) -> UInt = { _ in NSWindow.OcclusionState.visible.rawValue }
      replace("occlusionState", in: NSWindow.self, with: isVisible)
      let ignoresActivation: @convention(block) (AnyObject, Bool) -> Void = { _, _ in }
      replace("activateIgnoringOtherApps:", in: NSApplication.self, with: ignoresActivation)
      let ignores: @convention(block) (AnyObject) -> Void = { _ in }
      replace("activate", in: NSApplication.self, with: ignores)
      if ReferenceRun.current?.keepsDesktopTint != true { hideDesktopTint() }
      keepLevel()
      for name in ["orderFront:", "orderFrontRegardless", "makeKeyAndOrderFront:"] { lowerBefore(name) }
      lowerBeforeOrdering()
    }

    private static func lookActive() {
      let isTrue: @convention(block) (AnyObject) -> Bool = { _ in true }
      for name in ["isKeyWindow", "isMainWindow", "hasKeyAppearance", "_hasActiveAppearance", "_hasActiveControls"] {
        replace(name, in: NSWindow.self, with: isTrue)
      }
      replace("isActive", in: NSApplication.self, with: isTrue)
    }

    private static func lower(_ window: AnyObject) {
      guard let window = window as? NSWindow else { return }
      window.ignoresMouseEvents = true
      window.level = .normal
    }

    private static func lowerBefore(_ name: String) {
      let selector = NSSelectorFromString(name)
      guard let method = class_getInstanceMethod(NSWindow.self, selector) else { return }
      typealias Show = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
      let original = unsafeBitCast(method_getImplementation(method), to: Show.self)
      let block: @convention(block) (AnyObject, AnyObject?) -> Void = { window, sender in
        lower(window)
        original(window, selector, sender)
      }
      method_setImplementation(method, imp_implementationWithBlock(block))
    }

    private static func lowerBeforeOrdering() {
      let selector = NSSelectorFromString("orderWindow:relativeTo:")
      guard let method = class_getInstanceMethod(NSWindow.self, selector) else { return }
      typealias Order = @convention(c) (AnyObject, Selector, Int, Int) -> Void
      let original = unsafeBitCast(method_getImplementation(method), to: Order.self)
      let block: @convention(block) (AnyObject, Int, Int) -> Void = { window, place, other in
        lower(window)
        original(window, selector, place, other)
      }
      method_setImplementation(method, imp_implementationWithBlock(block))
    }

    private static func replace(_ name: String, in type: AnyClass, with block: Any) {
      guard let method = class_getInstanceMethod(type, NSSelectorFromString(name)) else { return }
      method_setImplementation(method, imp_implementationWithBlock(block))
    }

    private static func hideDesktopTint() {
      guard let tint = NSClassFromString("CAChameleonLayer") else { return }
      let hides = #selector(setter: CALayer.isHidden)
      let names = #selector(setter: CALayer.name)
      typealias Hide = @convention(c) (AnyObject, Selector, Bool) -> Void
      typealias Name = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
      let hide = unsafeBitCast(class_getMethodImplementation(CALayer.self, hides), to: Hide.self)
      let name = unsafeBitCast(class_getMethodImplementation(CALayer.self, names), to: Name.self)
      let staysHidden: @convention(block) (AnyObject, Bool) -> Void = { layer, _ in hide(layer, hides, true) }
      let startsHidden: @convention(block) (AnyObject, AnyObject?) -> Void = { layer, text in
        name(layer, names, text)
        hide(layer, hides, true)
      }
      class_replaceMethod(tint, hides, imp_implementationWithBlock(staysHidden), "v@:B")
      class_replaceMethod(tint, names, imp_implementationWithBlock(startsHidden), "v@:@")
    }

    private static func keepLevel() {
      let selector = NSSelectorFromString("setLevel:")
      guard let method = class_getInstanceMethod(NSWindow.self, selector) else { return }
      typealias SetLevel = @convention(c) (AnyObject, Selector, Int) -> Void
      let original = unsafeBitCast(method_getImplementation(method), to: SetLevel.self)
      let behind = behindOthers
      let block: @convention(block) (AnyObject, Int) -> Void = { window, level in
        original(window, selector, behind + max(0, min(level, 100)) / 10)
      }
      method_setImplementation(method, imp_implementationWithBlock(block))
    }

    static func placeMainWindow() {
      guard let run = ReferenceRun.current, let window = mainWindow, let screen = NSScreen.screens.first else { return }
      for window in NSApp.windows { lower(window) }
      let size = NSSize(width: run.width, height: run.height)
      let origin = NSPoint(
        x: (screen.frame.midX - size.width / 2).rounded(), y: (screen.frame.midY - size.height / 2).rounded())
      window.setFrame(NSRect(origin: origin, size: size), display: true)
    }

    static func alignSettings() {
      guard
        let window = NSApp.windows.first(where: {
          $0.isVisible && $0.identifier?.rawValue == "com_apple_SwiftUI_Settings_window"
        }),
        let screen = window.screen
      else { return }
      window.setFrameOrigin(NSPoint(x: screen.visibleFrame.maxX - window.frame.width, y: window.frame.minY))
    }

    static func resize(to size: NSSize) {
      guard let window = mainWindow else { return }
      let top = window.frame.maxY
      window.setFrame(
        NSRect(x: window.frame.minX, y: top - size.height, width: size.width, height: size.height), display: true)
    }

    static func checkWindows() {
      guard let run = ReferenceRun.current else { return }
      let visible = NSApp.windows.filter(\.isVisible)
      guard !visible.isEmpty,
        visible.allSatisfy({ $0.ignoresMouseEvents && $0.level.rawValue < NSWindow.Level.normal.rawValue })
      else { return }
      try? "\(visible.count)".write(toFile: run.readyFile + ".checked", atomically: true, encoding: .utf8)
    }

    static func announce() {
      guard let run = ReferenceRun.current, let window = mainWindow else { return }
      try? "\(window.windowNumber)".write(toFile: run.readyFile, atomically: true, encoding: .utf8)
    }

    private static var mainWindow: NSWindow? {
      NSApp.windows.first { $0.isVisible && $0.styleMask.contains(.titled) }
    }
  }
#endif
