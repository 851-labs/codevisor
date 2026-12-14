import AppKit
import CodevisorCore
import CodevisorUI
import OSLog
import TranscriptKit

struct StuckTranscriptProbe {
  static let firstReportDelay: Duration = .seconds(2)
  static let repeatDelay: Duration = .seconds(30)
  private static let logger = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "Codevisor", category: "StuckTranscript")

  let controller: SessionController
  let surface: TranscriptPresentationSurface
  let request: TranscriptProjectionRequest
  let isMounted: Bool

  func report() {
    let line = [controllerState, surfaceState, scrollViewState].joined(separator: " ")
    Self.logger.notice("stuck_transcript \(line, privacy: .public)")
  }

  private var controllerState: String {
    [
      "session=\(controller.serverSession?.id.uuidString ?? "none")",
      "status=\(statusName)",
      "loadingHistory=\(controller.isLoadingInitialHistory)",
      "awaitingHistory=\(controller.isAwaitingInitialHistory)",
      "bot=\(controller.presentsBotConversation)",
      "cachedModel=\(controller.showsCachedTranscript)",
      "serverReady=\(controller.isServerReady)",
    ].joined(separator: " ")
  }

  private var statusName: String {
    switch controller.status {
    case .idle: "idle"
    case .connecting: "connecting"
    case .failed: "failed"
    }
  }

  private var surfaceState: String {
    [
      "mounted=\(isMounted)",
      "warm=\(surface.isWarm)",
      "attached=\(surface.isAttachedToWindow)",
      "projectionPending=\(surface.projection.isPending(currentRequest: request))",
      "rows=\(surface.projection.rows.count)",
    ].joined(separator: " ")
  }

  private var scrollViewState: String {
    guard let view = surface.existingScrollView else { return "scrollView=none" }

    let visible = view.virtualLayout.keys(in: view.visibleRowRange)
    let hosts = visible.compactMap { view.mountedHosts[$0] }
    return [
      "inWindow=\(view.window != nil)",
      "onScreen=\(view.isOnScreen)",
      "deferred=\(view.offscreenConfiguration != nil)",
      "detaching=\(view.isDetaching)",
      "awaitingWarm=\(view.isAwaitingWarmProjection)",
      "positioned=\(view.initialPositionApplied)",
      "height=\(Int(view.contentView.bounds.height))",
      "viewLoading=\(view.isLoadingInitialHistory)",
      "viewPreparing=\(view.isPreparingInitialProjection)",
      "viewAwaitingActive=\(view.isAwaitingFirstActiveProjection)",
      "pendingHeights=\(view.pendingMeasuredHeights.count)",
      "mountedHosts=\(view.mountedHosts.count)",
      "visibleRows=\(visible.count)",
      "unmounted=\(visible.count - hosts.count)",
      "unmeasured=\(visible.count { view.measurements[$0] == nil })",
      "stale=\(visible.count { view.measurements.isStale($0) })",
      "awaitingLayout=\(hosts.count { !$0.isPresentationReady })",
      "awaitingGeometry=\(hosts.count { !$0.isAttachmentGeometryReady })",
    ].joined(separator: " ")
  }
}
