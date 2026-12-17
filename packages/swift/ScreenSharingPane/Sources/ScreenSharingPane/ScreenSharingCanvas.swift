#if os(iOS)
  import ScreenSharing
  import SwiftUI
  import UIKit

  struct ScreenSharingCanvas: UIViewRepresentable {
    let model: ScreenSharingPaneModel

    func makeUIView(context: Context) -> ScreenSharingCanvasView { ScreenSharingCanvasView(model: model) }

    func updateUIView(_ view: ScreenSharingCanvasView, context: Context) {
      view.attach(model.session)
      view.updateCursor()
      view.showKeyboard(model.keyboardShown)
    }

    static func dismantleUIView(_ view: ScreenSharingCanvasView, coordinator: ()) { view.stop() }
  }

  final class ScreenSharingCanvasView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    private let model: ScreenSharingPaneModel
    private let scrollView = UIScrollView()
    private let content = UIView()
    private let keyInput: ScreenSharingKeyInputView
    private var metal: ScreenSharingMetalView?
    private weak var mailbox: ScreenSharingFrameMailbox?
    private var videoSize: CGSize?
    private let twoFingerPan = UIPanGestureRecognizer()
    private var scrollZoom: CGFloat = 1
    private var scrollTranslation: CGPoint = .zero
    private var scrollSuppressed = false
    private let cursor = ScreenSharingCursorView()
    private var dragFinger: CGPoint?
    private var heldGesture: UIGestureRecognizer?

    init(model: ScreenSharingPaneModel) {
      self.model = model
      keyInput = ScreenSharingKeyInputView(model: model)
      super.init(frame: .zero)
      backgroundColor = .clear
      scrollView.delegate = self
      scrollView.minimumZoomScale = 1
      scrollView.maximumZoomScale = 5
      scrollView.bouncesZoom = true
      scrollView.showsVerticalScrollIndicator = false
      scrollView.showsHorizontalScrollIndicator = false
      scrollView.contentInsetAdjustmentBehavior = .never
      scrollView.panGestureRecognizer.isEnabled = false
      scrollView.accessibilityIdentifier = "screen-sharing.canvas"
      addSubview(scrollView)
      scrollView.addSubview(content)
      addSubview(cursor)
      addSubview(keyInput)
      installGestures()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var canBecomeFirstResponder: Bool { true }

    func attach(_ session: (any ScreenSharingViewingSession)?) {
      guard let session else {
        detachVideo()
        return
      }
      guard session.frames !== mailbox else { return }
      detachVideo()
      mailbox = session.frames
      guard
        let metal = try? ScreenSharingMetalView(
          mailbox: session.frames, metrics: session.metrics, renderOnArrival: true)
      else { return }
      metal.isUserInteractionEnabled = false
      metal.frame = content.bounds
      metal.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      metal.onFrameSize = { [weak self] size in self?.frameSizeChanged(size) }
      content.addSubview(metal)
      self.metal = metal
    }

    func showKeyboard(_ shown: Bool) {
      if shown {
        if !keyInput.isFirstResponder { _ = keyInput.becomeFirstResponder() }
      } else if keyInput.isFirstResponder {
        _ = keyInput.resignFirstResponder()
      }
    }

    func stop() {
      cancelDrag()
      detachVideo()
      _ = keyInput.resignFirstResponder()
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil else { return }
      holdContentPopGesture()
      if !model.keyboardShown { _ = becomeFirstResponder() }
    }

    override func willMove(toWindow newWindow: UIWindow?) {
      super.willMove(toWindow: newWindow)
      guard newWindow == nil else { return }
      cancelDrag()
      releaseContentPopGesture()
    }

    private func holdContentPopGesture() {
      guard heldGesture == nil else { return }
      var responder: UIResponder? = next
      while let current = responder, !(current is UIViewController) { responder = current.next }
      guard
        let gesture = (responder as? UIViewController)?.navigationController?.interactiveContentPopGestureRecognizer,
        gesture.isEnabled
      else { return }
      gesture.isEnabled = false
      heldGesture = gesture
    }

    private func releaseContentPopGesture() {
      heldGesture?.isEnabled = true
      heldGesture = nil
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      scrollView.frame = bounds
      layoutContent()
      updateCursor()
    }

    private func detachVideo() {
      cancelDrag()
      cursor.isHidden = true
      videoSize = nil
      metal?.stop()
      metal?.removeFromSuperview()
      metal = nil
      mailbox = nil
    }

    private func frameSizeChanged(_ size: CGSize) {
      guard size.width > 0, size.height > 0, size != videoSize else { return }
      videoSize = size
      model.videoSize = size
      scrollView.setZoomScale(1, animated: false)
      setNeedsLayout()
    }

    private func layoutContent() {
      guard scrollView.zoomScale == 1 || content.bounds.isEmpty else {
        centerContent()
        return
      }
      let available = bounds.size
      guard available.width > 0, available.height > 0 else { return }
      let video = videoSize ?? available
      let scale = min(available.width / video.width, available.height / video.height)
      let fitted = CGSize(width: (video.width * scale).rounded(), height: (video.height * scale).rounded())
      content.bounds = CGRect(origin: .zero, size: fitted)
      content.transform = .identity
      content.frame = CGRect(origin: .zero, size: fitted)
      metal?.frame = content.bounds
      scrollView.contentSize = fitted
      centerContent()
    }

    private func centerContent() {
      let size = scrollView.contentSize
      let x = max(0, (scrollView.bounds.width - size.width) / 2)
      let y = max(0, (scrollView.bounds.height - size.height) / 2)
      scrollView.contentInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { content }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
      centerContent()
      positionCursor()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) { positionCursor() }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
      updateCursor()
    }

    private var cursorLocation: CGPoint {
      CGPoint(x: model.cursor.x * content.bounds.width, y: model.cursor.y * content.bounds.height)
    }

    func updateCursor() {
      let location = cursorLocation
      cursor.isHidden = videoSize == nil
      guard !cursor.isHidden else { return }
      if !scrollView.isZooming {
        let offset = ScreenSharingEdgeScroll.offset(
          for: content.convert(location, to: scrollView), in: scrollView.bounds,
          contentSize: scrollView.contentSize)
        if offset != scrollView.contentOffset { scrollView.contentOffset = offset }
      }
      positionCursor()
    }

    private func positionCursor() {
      cursor.show(at: content.convert(cursorLocation, to: self), in: bounds)
    }

    private func installGestures() {
      let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
      let secondaryTap = UITapGestureRecognizer(target: self, action: #selector(secondaryTapped(_:)))
      secondaryTap.numberOfTouchesRequired = 2
      tap.require(toFail: secondaryTap)
      let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
      pan.maximumNumberOfTouches = 1
      let hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
      twoFingerPan.addTarget(self, action: #selector(twoFingerPanned(_:)))
      twoFingerPan.minimumNumberOfTouches = 2
      twoFingerPan.maximumNumberOfTouches = 2
      twoFingerPan.delegate = self
      for recognizer in [tap, secondaryTap, pan, hold, twoFingerPan] {
        scrollView.addGestureRecognizer(recognizer)
      }
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer,
      shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
      gestureRecognizer === twoFingerPan && other === scrollView.pinchGestureRecognizer
    }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
      model.tap(time: ProcessInfo.processInfo.systemUptime)
      ripple(at: cursorLocation)
    }

    @objc private func secondaryTapped(_ recognizer: UITapGestureRecognizer) {
      model.secondaryClick()
      ripple(at: cursorLocation)
    }

    @objc private func panned(_ recognizer: UIPanGestureRecognizer) {
      switch recognizer.state {
      case .began, .changed, .ended:
        moveCursor(by: recognizer.translation(in: self))
        recognizer.setTranslation(.zero, in: self)
      default:
        break
      }
    }

    private func moveCursor(by delta: CGPoint) {
      model.moveCursor(by: delta, in: content.frame.size)
      updateCursor()
    }

    @objc private func held(_ recognizer: UILongPressGestureRecognizer) {
      let finger = recognizer.location(in: self)
      switch recognizer.state {
      case .began:
        dragFinger = finger
        model.dragBegan()
        ripple(at: cursorLocation)
      case .changed, .ended:
        guard let previous = dragFinger else { return }
        dragFinger = finger
        moveCursor(by: CGPoint(x: finger.x - previous.x, y: finger.y - previous.y))
        if recognizer.state == .ended { cancelDrag() }
      case .cancelled, .failed:
        cancelDrag()
      default:
        break
      }
    }

    private func cancelDrag() {
      guard dragFinger != nil else { return }
      dragFinger = nil
      model.dragEnded()
    }

    @objc private func twoFingerPanned(_ recognizer: UIPanGestureRecognizer) {
      switch recognizer.state {
      case .began:
        scrollZoom = scrollView.zoomScale
        scrollTranslation = .zero
        scrollSuppressed = false
        model.scrollBegan()
      case .changed:
        if abs(scrollView.zoomScale - scrollZoom) / scrollZoom > 0.03 { scrollSuppressed = true }
        guard !scrollSuppressed, let video = videoSize, content.bounds.width > 0 else { return }
        let translation = recognizer.translation(in: content)
        let ratio = video.width / content.bounds.width
        let dx = (translation.x - scrollTranslation.x) * ratio
        let dy = (translation.y - scrollTranslation.y) * ratio
        scrollTranslation = translation
        model.scrolled(dx: dx, dy: dy)
      default:
        break
      }
    }

    private func ripple(at location: CGPoint) {
      let point = content.convert(location, to: self)
      let ring = CAShapeLayer()
      let radius: CGFloat = 22
      ring.path = UIBezierPath(ovalIn: CGRect(x: -radius, y: -radius, width: radius * 2, height: radius * 2)).cgPath
      ring.position = point
      ring.fillColor = UIColor.tintColor.withAlphaComponent(0.25).cgColor
      ring.strokeColor = UIColor.tintColor.withAlphaComponent(0.8).cgColor
      ring.lineWidth = 2
      layer.addSublayer(ring)
      let scale = CABasicAnimation(keyPath: "transform.scale")
      scale.fromValue = 0.4
      scale.toValue = 1
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = 1
      fade.toValue = 0
      let group = CAAnimationGroup()
      group.animations = [scale, fade]
      group.duration = 0.35
      group.timingFunction = CAMediaTimingFunction(name: .easeOut)
      ring.opacity = 0
      CATransaction.begin()
      CATransaction.setCompletionBlock { ring.removeFromSuperlayer() }
      ring.add(group, forKey: "ripple")
      CATransaction.commit()
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
      let unhandled = ScreenSharingKeyInputView.forward(presses, to: model)
      if !unhandled.isEmpty { super.pressesBegan(unhandled, with: event) }
    }
  }
#endif
