import SwiftUI

#if os(macOS)
  final class FeedTextView: NSTextView {
    var click: (() -> Void)?
    private let timing = FeedClickTiming()
    private var followedLink = false
    private var shown: AttributedString?

    static func make() -> FeedTextView {
      let view = FeedTextView(usingTextLayoutManager: false)
      view.isEditable = false
      view.isSelectable = true
      view.drawsBackground = false
      view.textContainerInset = .zero
      view.textContainer?.lineFragmentPadding = 0
      view.textContainer?.widthTracksTextView = true
      view.isVerticallyResizable = false
      view.linkTextAttributes = [.foregroundColor: NSColor.controlAccentColor, .cursor: NSCursor.pointingHand]
      return view
    }

    override var canBecomeKeyView: Bool { false }

    func show(_ text: AttributedString) {
      guard text != shown else { return }

      shown = text
      textStorage?.setAttributedString(FeedTextStyle.native(text))
    }

    func height(forWidth width: CGFloat) -> CGFloat {
      guard let layoutManager, let textContainer else { return 0 }

      defer { textContainer.size = CGSize(width: bounds.width, height: .greatestFiniteMagnitude) }
      textContainer.size = CGSize(width: width, height: .greatestFiniteMagnitude)
      layoutManager.ensureLayout(for: textContainer)
      return ceil(layoutManager.usedRect(for: textContainer).height)
    }

    func clickWasOnLink() { followedLink = true }

    override func mouseDown(with event: NSEvent) {
      timing.cancel()
      followedLink = false
      super.mouseDown(with: event)
      guard event.clickCount == 1, selectedRange().length == 0, !followedLink, let click else { return }

      timing.runUnlessClickedAgain(click)
    }

    override func rightMouseDown(with event: NSEvent) {
      guard isInSelection(event) else { return nextResponder?.rightMouseDown(with: event) ?? () }

      super.rightMouseDown(with: event)
    }

    override func resignFirstResponder() -> Bool {
      let resigned = super.resignFirstResponder()
      if resigned { setSelectedRange(NSRange(location: 0, length: 0)) }
      return resigned
    }

    private func isInSelection(_ event: NSEvent) -> Bool {
      let index = characterIndexForInsertion(at: convert(event.locationInWindow, from: nil))
      return selectedRange().length > 0 && NSLocationInRange(index, selectedRange())
    }
  }
#else
  final class FeedTextView: UITextView, UIGestureRecognizerDelegate {
    var tapped: (() -> Void)?
    private var shown: AttributedString?

    static func make() -> FeedTextView {
      let view = FeedTextView(usingTextLayoutManager: false)
      view.isEditable = false
      view.isScrollEnabled = false
      view.backgroundColor = .clear
      view.textContainerInset = .zero
      view.textContainer.lineFragmentPadding = 0
      view.linkTextAttributes = [.foregroundColor: UIColor.tintColor]
      view.listenForTaps()
      return view
    }

    func show(_ text: AttributedString) {
      guard text != shown else { return }

      shown = text
      attributedText = FeedTextStyle.native(text)
    }

    private func listenForTaps() {
      let twice = UITapGestureRecognizer()
      twice.numberOfTapsRequired = 2
      twice.cancelsTouchesInView = false
      twice.delegate = self
      let once = UITapGestureRecognizer(target: self, action: #selector(tappedOnce))
      once.cancelsTouchesInView = false
      once.delegate = self
      once.require(toFail: twice)
      addGestureRecognizer(twice)
      addGestureRecognizer(once)
    }

    @objc private func tappedOnce(_ tap: UITapGestureRecognizer) {
      guard link(at: tap.location(in: self)) == nil else { return }

      tapped?()
    }

    private func link(at point: CGPoint) -> Any? {
      guard let position = characterRange(at: point) else { return nil }

      let index = offset(from: beginningOfDocument, to: position.start)
      return textStorage.attribute(.link, at: index, effectiveRange: nil)
    }
  }
#endif
