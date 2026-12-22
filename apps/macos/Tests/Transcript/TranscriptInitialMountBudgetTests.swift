import AppKit
import CodevisorCore
import CodevisorUI
import QuartzCore
import SwiftUI
import Testing
import TranscriptKit
@testable import TranscriptSurface

@Suite("Initial transcript mounting", .serialized)
@MainActor
struct TranscriptInitialMountBudgetTests {
  @Test("Replacing the display link preserves an unfinished virtualizer frame")
  func replacementDisplayLinkResumesMounting() throws {
    let view = surface()
    let window = NSWindow(contentRect: view.frame, styleMask: [.borderless], backing: .buffered, defer: false)
    let controller = SessionController(
      project: .fromFolder(URL(fileURLWithPath: "/tmp/transcript-frame-handoff")),
      configCache: ConfigOptionCache(store: InMemoryStore()))
    view.sessionController = controller
    window.contentView = view
    defer {
      view.prepareForDismantle()
      window.contentView = nil
      _ = controller
    }
    view.remainingMountsThisFrame = 0
    view.rebuildDocumentGeometry()
    try #require(view.mountedRowsUpdateRequested)
    try #require(view.displayFrameRequested)
    try #require(view.mountedHosts.isEmpty)
    try #require(view.pendingMeasuredHeights.isEmpty)

    view.reinstallPresentationFrameDriver()

    #expect(view.mountedRowsUpdateRequested)
    #expect(view.displayFrameRequested)
    let link = try #require(view.presentationDisplayLink)
    #expect(!link.isPaused)
    view.presentationDisplayLinkDidFire(link)
    #expect(!view.mountedHosts.isEmpty)
  }

  private func surface() -> VirtualizedTranscriptScrollView {
    _ = NSApplication.shared
    let view = VirtualizedTranscriptScrollView(frame: NSRect(x: 0, y: 0, width: 900, height: 600))
    view.layoutSubtreeIfNeeded()
    view.isPreparingInitialProjection = false
    view.initialPositionConfigured = true
    view.initialPositionApplied = true
    view.mountWorkTime = { 0 }
    let rows = (0..<20).map { index in
      TranscriptVirtualRow(id: .message(UUID()), content: .error("Row \(index)"), estimatedHeight: 24)
    }
    view.rowContent = { AnyView(Color.clear.frame(height: $0.estimatedHeight)) }
    _ = view.rowSet.replaceRows(rows)
    for row in rows { view.measurements.setExact(row.estimatedHeight, for: row.layoutKey) }
    view.presentationDisplayLink = view.displayLink(
      target: view, selector: #selector(view.presentationDisplayLinkDidFire(_:)))
    return view
  }

  @Test("A reopened transcript waits for visible rows but not an unfinished row above the viewport")
  func visibleRowsUnlockInitialPresentation() throws {
    let view = surface()
    defer { view.prepareForDismantle() }
    view.isLoadingInitialHistory = true
    view.remainingMountsThisFrame = view.rows.count
    view.rebuildDocumentGeometry()
    view.setDistanceFromBottom(0)
    view.updateMountedRows()
    for host in view.mountedHosts.values { host.prepareForImmediatePresentation() }
    view.commitPendingMeasurements()

    let first = try #require(view.rows.first)
    let last = try #require(view.rows.last)
    let offscreen = try #require(view.mountedHosts[first.layoutKey])
    try #require(offscreen.frame.maxY < view.contentView.bounds.minY)
    view.attachmentGeometryReadinessDidChange(false, for: first.layoutKey)
    try #require(!offscreen.isAttachmentGeometryReady)
    view.measurements.markStale(last.layoutKey)
    view.isLoadingInitialHistory = false
    view.updateInitialPresentationReadiness()
    #expect(view.transcriptDocumentView.alphaValue == 0)

    view.recordMeasuredHeight(last.estimatedHeight, for: last.layoutKey)
    view.commitPendingMeasurements()
    #expect(view.transcriptDocumentView.alphaValue == 1)
  }

  @Test("Cold viewport preparation yields when its mount allowance is exhausted")
  func coldWindowYields() {
    let view = surface()
    defer { view.prepareForDismantle() }
    view.remainingMountsThisFrame = 2

    view.rebuildDocumentGeometry()

    #expect(view.mountedHosts.count == 2)
    #expect(!view.isInitialPresentationReady)
    #expect(view.mountedRowsUpdateRequested)
    view.updateMountedRows()
    view.updateInitialPresentationReadiness()
    #expect(view.mountedHosts.count == 2)
    if let link = view.presentationDisplayLink {
      view.presentationDisplayLinkDidFire(link)
    }
    #expect(view.mountedHosts.count > 2)
    #expect(view.mountedHosts.count <= 2 + view.maximumMountsPerFrame)
  }

  @Test("Restoring a viewport finishes layout for preloaded rows after the frame budget runs out")
  func restoresPreloadedRowsAfterBudgetExhaustion() throws {
    let view = surface()
    defer { view.prepareForDismantle() }
    view.measurements.removeAll(keepingCapacity: true)
    view.isLoadingInitialHistory = true
    view.remainingMountsThisFrame = view.rows.count
    view.rebuildDocumentGeometry()
    view.commitPendingMeasurements()
    let first = try #require(view.rows.first)
    let host = try #require(view.mountedHosts[first.layoutKey])
    try #require(!host.isPresentationReady)

    view.remainingMountsThisFrame = 0
    view.followsLatest = false
    view.setViewportTop(0)
    view.isLoadingInitialHistory = false
    view.updateMountedRows()
    view.updateInitialPresentationReadiness()
    try #require(view.measurements[first.layoutKey] == nil)
    try #require(view.transcriptDocumentView.alphaValue == 0)

    let link = try #require(view.presentationDisplayLink)
    for _ in view.rows.indices where view.displayFrameRequested {
      view.presentationDisplayLinkDidFire(link)
    }

    #expect(view.measurements[first.layoutKey] == first.estimatedHeight)
    #expect(view.transcriptDocumentView.alphaValue == 1)
  }

  @Test("Cold mounting yields when the work clock reaches the frame budget")
  func coldWindowHonorsTimeBudget() {
    let view = surface()
    defer { view.prepareForDismantle() }
    var time: CFTimeInterval = 0
    view.mountWorkTime = { time }
    view.rowContent = { row in
      time += view.mountWorkBudget
      return AnyView(Color.clear.frame(height: row.estimatedHeight))
    }
    view.remainingMountsThisFrame = 20

    view.rebuildDocumentGeometry()

    #expect(view.mountedHosts.count == 1)
    #expect(view.mountedRowsUpdateRequested)
    #expect(!view.isInitialPresentationReady)
    view.updateMountedRows()
    #expect(view.mountedHosts.count == 1)
  }

  @Test("A visible transcript still mounts its complete viewport immediately")
  func visibleWindowKeepsCoverage() {
    let view = surface()
    defer { view.prepareForDismantle() }
    _ = view.initialPresentationGate.resolve(
      isHydrating: false, requiredKeys: [], resolvedKeys: [], hasPendingMeasurements: false)
    view.remainingMountsThisFrame = 0

    view.rebuildDocumentGeometry()

    let visible = view.virtualLayout.visibleRange(
      distanceFromBottom: view.currentDistanceFromBottom(), viewportHeight: view.contentView.bounds.height,
      overscanCount: 0)
    #expect(visible.count > 2)
    #expect(visible.allSatisfy { view.mountedHosts[view.virtualLayout.keys[$0]] != nil })
  }
}
