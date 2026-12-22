import AppKit
import Foundation
import PDFKit
import Quartz
import SwiftUI
import Testing

@testable import CodevisorUI

@MainActor
struct NativeFilePreviewTests {
  @Test("PDF attachments fit the first page and allow continuous scrolling and zooming", .timeLimit(.minutes(1)))
  func pdfNavigation() async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).PDF")
    defer { try? FileManager.default.removeItem(at: url) }
    let document = PDFDocument()
    document.insert(PDFPage(), at: 0)
    document.insert(PDFPage(), at: 1)
    try #require(document.write(to: url))

    let host = NSHostingView(rootView: NativeFilePreview(url: url))
    let window = mount(host, size: NSSize(width: 600, height: 300))
    defer { window.close() }
    let viewer = subview(PDFView.self, in: host)
    if let pdf = viewer, pdf.document == nil {
      for await _ in NotificationCenter.default.notifications(named: .PDFViewDocumentChanged, object: pdf) {
        break
      }
    }
    host.layoutSubtreeIfNeeded()
    let center = NSPoint(x: host.bounds.midX, y: host.bounds.midY)
    let target = try #require(host.hitTest(center))
    let scroll = try #require(target.enclosingScrollView)
    let pdf = try #require(viewer)
    let firstPage = try #require(pdf.document?.page(at: 0))
    let firstFrame = pdf.convert(firstPage.bounds(for: pdf.displayBox), from: firstPage)
    #expect(pdf.bounds.insetBy(dx: -1, dy: -1).contains(firstFrame))
    let secondPage = try #require(pdf.document?.page(at: 1))
    let pageBounds = secondPage.bounds(for: pdf.displayBox)
    #expect(!pdf.bounds.intersects(pdf.convert(pageBounds, from: secondPage)))

    let before = scroll.documentVisibleRect
    scroll.contentView.scroll(to: NSPoint(x: before.minX, y: before.minY + before.height / 4))

    #expect(scroll.documentVisibleRect.origin.y != before.origin.y)
    #expect(pdf.bounds.intersects(pdf.convert(firstPage.bounds(for: pdf.displayBox), from: firstPage)))
    #expect(pdf.bounds.intersects(pdf.convert(pageBounds, from: secondPage)))

    #expect(scroll.allowsMagnification)
    let anchor = scroll.contentView.convert(center, from: host)
    let fittedScale = pdf.scaleFactor
    scroll.setMagnification(fittedScale * 0.8, centeredAt: anchor)
    let smallerScale = pdf.scaleFactor
    #expect(smallerScale < fittedScale)
    scroll.setMagnification(fittedScale, centeredAt: anchor)
    #expect(pdf.scaleFactor > smallerScale)
  }

  @Test("A preview keeps its file and accepts updates after its window closes")
  func updatesAfterWindowCloses() throws {
    let host = NSHostingView(rootView: NativeFilePreview(url: URL(fileURLWithPath: "/tmp/first.txt")))
    let window = mount(host)
    let preview = try #require(subview(QLPreviewView.self, in: host))

    window.close()
    #expect(preview.previewItem?.previewItemURL?.lastPathComponent == "first.txt")
    host.rootView = NativeFilePreview(url: URL(fileURLWithPath: "/tmp/second.txt"))
    host.layoutSubtreeIfNeeded()

    #expect(preview.previewItem?.previewItemURL?.lastPathComponent == "second.txt")
  }

  private func mount(_ host: NSView, size: NSSize = NSSize(width: 200, height: 200)) -> NSWindow {
    let window = NSWindow(
      contentRect: NSRect(origin: .zero, size: size), styleMask: .borderless, backing: .buffered, defer: false
    )
    window.isReleasedWhenClosed = false
    window.contentView = host
    host.layoutSubtreeIfNeeded()
    return window
  }

  private func subview<View: NSView>(_ type: View.Type, in view: NSView) -> View? {
    view as? View ?? view.subviews.lazy.compactMap { subview(type, in: $0) }.first
  }
}
