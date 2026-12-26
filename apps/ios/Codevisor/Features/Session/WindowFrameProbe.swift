import SwiftUI
import UIKit

struct WindowFrameProbe: UIViewRepresentable {
  var clipsToSafeBottom = false
  let onChange: (CGRect) -> Void

  func makeUIView(context _: Context) -> WindowFrameProbeView {
    WindowFrameProbeView()
  }

  func updateUIView(_ view: WindowFrameProbeView, context _: Context) {
    view.clipsToSafeBottom = clipsToSafeBottom
    view.onChange = onChange
  }
}

final class WindowFrameProbeView: UIView {
  var clipsToSafeBottom = false
  var onChange: ((CGRect) -> Void)?
  private var lastReported: CGRect?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    backgroundColor = .clear
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func layoutSubviews() {
    super.layoutSubviews()
    report()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    lastReported = nil
    report()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    guard clipsToSafeBottom else { return }
    lastReported = nil
    report()
  }

  private func report() {
    guard let window else { return }
    let frame = convert(bounds, to: window)
    guard frame != lastReported else { return }
    lastReported = frame
    Task { @MainActor [weak self, weak window] in
      guard let self, let window, self.window === window, lastReported == frame else { return }
      var measured = frame
      if clipsToSafeBottom {
        let safeBottom = window.bounds.maxY - window.safeAreaInsets.bottom
        measured.size.height = max(0, min(frame.maxY, safeBottom) - frame.minY)
      }
      onChange?(measured)
    }
  }
}
