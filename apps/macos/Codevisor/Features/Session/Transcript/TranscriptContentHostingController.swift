import AppKit
import CodevisorUI
import SwiftUI

final class TranscriptContentHostingController: NSHostingController<AnyView> {
  var onLaidOutHeightChange: ((CGFloat) -> Void)?
  var onLayoutCompleted: (() -> Void)?
  private let layoutObserver = TranscriptContentLayoutObserver()
  private var lastReportedHeight: CGFloat = 0
  private var pendingLayoutSize: CGSize?

  override init(rootView: AnyView) {
    super.init(rootView: AnyView(EmptyView()))
    layoutObserver.onLayout = { [weak self] size in
      self?.pendingLayoutSize = size
      self?.reportPendingLayout()
    }
    installRootView(rootView)
  }

  @available(*, unavailable)
  required init?(coder _: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLayout() {
    super.viewDidLayout()
    reportPendingLayout()
    onLayoutCompleted?()
  }

  func installRootView(_ content: AnyView) {
    pendingLayoutSize = nil
    rootView = layoutObserver.install(content)
  }

  private func reportPendingLayout() {
    guard let size = pendingLayoutSize, abs(size.width - view.bounds.width) <= 0.5 else { return }
    pendingLayoutSize = nil
    let height = max(1, size.height.rounded(.up))
    guard abs(lastReportedHeight - height) > 0.5 else { return }
    lastReportedHeight = height
    onLaidOutHeightChange?(height)
  }

  func invalidateContentSize(forceReport: Bool = false) {
    if forceReport { lastReportedHeight = 0 }
    pendingLayoutSize = nil
    layoutObserver.invalidate()
    view.invalidateIntrinsicContentSize()
    view.needsLayout = true
    view.superview?.needsLayout = true
  }

  func resetReportedHeight() {
    lastReportedHeight = 0
    pendingLayoutSize = nil
    layoutObserver.invalidate()
  }

  func useKnownContentHeight(_ height: CGFloat) {
    lastReportedHeight = height
  }
}
