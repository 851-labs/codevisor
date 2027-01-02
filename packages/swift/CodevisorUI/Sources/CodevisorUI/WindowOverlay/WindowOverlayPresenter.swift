#if os(macOS)
  import AppKit

  @MainActor
  public final class WindowOverlayPresenter {
    private static let fadeIn: TimeInterval = 0.14

    private var overlay: WindowOverlayView?
    private var focusReturn: WindowFocusReturn?
    private var keyMonitor: Any?

    public init() {}

    public func present(in window: NSWindow?, makeOverlay: () -> WindowOverlayView) {
      guard overlay == nil, let window, let frame = window.contentView?.superview else { return }

      let overlay = makeOverlay()
      overlay.frame = frame.bounds
      overlay.autoresizingMask = [.width, .height]
      overlay.alphaValue = 0
      focusReturn = WindowFocusReturn(window: window)
      frame.addSubview(overlay, positioned: .above, relativeTo: nil)
      NSAnimationContext.runAnimationGroup { context in
        context.duration = Self.fadeIn
        overlay.animator().alphaValue = 1
      }
      self.overlay = overlay
      keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
        self?.consumes(event) == true ? nil : event
      }
    }

    public func remove() {
      guard let overlay else { return }

      if let keyMonitor { NSEvent.removeMonitor(keyMonitor) }
      keyMonitor = nil
      overlay.removeFromSuperview()
      self.overlay = nil
      focusReturn?.restore()
      focusReturn = nil
    }

    private func consumes(_ event: NSEvent) -> Bool {
      guard let overlay, event.window === overlay.window else { return false }
      return overlay.consume(event)
    }
  }
#endif
