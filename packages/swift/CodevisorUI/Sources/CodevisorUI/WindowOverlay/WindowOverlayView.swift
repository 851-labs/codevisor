#if os(macOS)
  import AppKit
  import SwiftUI

  open class WindowOverlayView: NSView {
    public init(content: some View) {
      super.init(frame: .zero)
      let host = NSHostingView(rootView: content)
      host.frame = bounds
      host.autoresizingMask = [.width, .height]
      addSubview(host)
    }

    @available(*, unavailable)
    public required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    open func consume(_ event: NSEvent) -> Bool { false }

    public var holdsFocus: Bool {
      (window?.firstResponder as? NSView)?.isDescendant(of: self) == true
    }

    public static func isCloseCommand(_ event: NSEvent) -> Bool {
      event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command
        && event.charactersIgnoringModifiers == "w"
    }

    public override func mouseDown(with event: NSEvent) {}

    public override func scrollWheel(with event: NSEvent) {}
  }
#endif
