import AppKit
import Foundation
import Quartz
import SwiftUI
import Testing

@testable import CodevisorUI

@MainActor
struct NativeFilePreviewTests {
  @Test("A preview keeps its file and accepts updates after its window closes")
  func updatesAfterWindowCloses() throws {
    let host = NSHostingView(rootView: NativeFilePreview(url: URL(fileURLWithPath: "/tmp/first.txt")))
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 200, height: 200), styleMask: .borderless, backing: .buffered, defer: false
    )
    window.isReleasedWhenClosed = false
    window.contentView = host
    host.layoutSubtreeIfNeeded()
    let preview = try #require(previewView(in: host))

    window.close()
    #expect(preview.previewItem?.previewItemURL?.lastPathComponent == "first.txt")
    host.rootView = NativeFilePreview(url: URL(fileURLWithPath: "/tmp/second.txt"))
    host.layoutSubtreeIfNeeded()

    #expect(preview.previewItem?.previewItemURL?.lastPathComponent == "second.txt")
  }

  private func previewView(in view: NSView) -> QLPreviewView? {
    view as? QLPreviewView ?? view.subviews.lazy.compactMap(previewView).first
  }
}
