#if os(macOS)
  import AppKit
  import SwiftUI
  import Testing

  @testable import CodevisorUI

  @MainActor
  @Suite("Queued message animation")
  struct TranscriptQueueSendSourcesTests {
    @Test("A window can deallocate with a queued message still attached")
    func releaseWindowWithQueue() {
      let anchor = TranscriptQueueSendAnchorView(id: UUID().uuidString, text: "Still queued")
      autoreleasepool {
        let window = windowWithQueue(anchor)
        #expect(anchor.window === window)
      }
      #expect(anchor.window == nil)
    }

    @Test("Sending a queued message can animate from its last position after the row disappears")
    func stageAfterRemovingRow() {
      let id = UUID()
      let anchor = TranscriptQueueSendAnchorView(id: id.uuidString, text: "Send now")
      let window = windowWithQueue(anchor)
      let session = ObjectIdentifier(window)
      defer {
        TranscriptSendStaging.shared.cancel(session: session)
        window.close()
      }

      anchor.removeFromSuperview()
      TranscriptQueueSendSources.shared.stageFlight(for: id, session: session, bubble: .blue)

      #expect(TranscriptSendStaging.shared.hasStage(for: session))
    }

    private func windowWithQueue(_ anchor: NSView) -> NSWindow {
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 480, height: 320),
        styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      anchor.frame = NSRect(x: 20, y: 60, width: 300, height: 24)
      window.contentView?.addSubview(anchor)
      window.contentView?.layoutSubtreeIfNeeded()
      return window
    }
  }
#endif
