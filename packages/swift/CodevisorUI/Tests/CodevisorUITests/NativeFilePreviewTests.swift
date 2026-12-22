import AppKit
import Foundation
import PDFKit
import Quartz
import SwiftUI
import Testing

@testable import CodevisorUI

@MainActor
struct NativeFilePreviewTests {
  @Test("PDF attachments fit the first page and support continuous scrolling and pinch zoom", .timeLimit(.minutes(1)))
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
    let wheel = try #require(
      CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -75, wheel2: 0, wheel3: 0))
    target.scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))

    #expect(scroll.documentVisibleRect.origin.y != before.origin.y)
    #expect(pdf.bounds.intersects(pdf.convert(firstPage.bounds(for: pdf.displayBox), from: firstPage)))
    #expect(pdf.bounds.intersects(pdf.convert(pageBounds, from: secondPage)))

    let fittedScale = pdf.scaleFactor
    pinch(target, at: center, by: -0.2)
    let smallerScale = pdf.scaleFactor
    #expect(smallerScale < fittedScale)
    pinch(target, at: center, by: 0.2)
    #expect(pdf.scaleFactor > smallerScale)
  }

  private func pinch(_ target: NSView, at center: NSPoint, by amount: CGFloat) {
    let event = Pinch()
    event.center = center
    for phase: NSEvent.Phase in [.began, .changed, .ended] {
      event.gesturePhase = phase
      event.amount = phase == .changed ? amount : 0
      target.magnify(with: event)
    }
  }

  private final class Pinch: NSEvent {
    var center: NSPoint = .zero
    var gesturePhase: NSEvent.Phase = .began
    var amount: CGFloat = 0

    override var type: NSEvent.EventType { .magnify }
    override var phase: NSEvent.Phase { gesturePhase }
    override var magnification: CGFloat { amount }
    override var locationInWindow: NSPoint { center }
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
