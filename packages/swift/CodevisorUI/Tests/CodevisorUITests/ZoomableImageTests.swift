#if canImport(AppKit)
  import AppKit
  import Testing

  @testable import CodevisorUI

  @MainActor
  struct ZoomableImageTests {
    @Test("Small images fit as the preview resizes above and below the normal zoom limit")
    func resizeSmallImage() {
      let view = ZoomableImageScrollView(frame: NSRect(x: 0, y: 0, width: 480, height: 600))
      view.show(NSImage(size: NSSize(width: 24, height: 24)))
      view.layoutSubtreeIfNeeded()
      #expect(view.magnification == 20)

      view.setFrameSize(NSSize(width: 480, height: 96))
      view.layoutSubtreeIfNeeded()
      #expect(view.magnification == 4)
      #expect(view.maxMagnification == 8)

      view.setFrameSize(NSSize(width: 480, height: 288))
      view.layoutSubtreeIfNeeded()
      #expect(view.magnification == 12)
    }
  }
#endif
