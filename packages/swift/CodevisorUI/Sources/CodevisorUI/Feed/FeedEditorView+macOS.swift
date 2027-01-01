#if os(macOS)
  import AppKit
  import CodevisorCore

  final class FeedEditorView: NSTextView {
    private static let caretMargin: CGFloat = 12

    weak var editor: FeedEditor?
    private var hasTakenFocus = false

    static func make(for editor: FeedEditor) -> FeedEditorView {
      let view = FeedEditorView(usingTextLayoutManager: false)
      view.isRichText = false
      view.importsGraphics = false
      view.allowsUndo = true
      view.drawsBackground = false
      view.font = FeedEditorFont.native
      view.textColor = .labelColor
      view.inlinePredictionType = .no
      view.textContainerInset = .zero
      view.textContainer?.lineFragmentPadding = 0
      view.textContainer?.widthTracksTextView = true
      view.isVerticallyResizable = false
      view.followTypingPreferences()
      view.editor = editor
      editor.view = view
      return view
    }

    var typedText: String { string }

    var selection: NSRange { selectedRange() }

    var caret: Int { NSMaxRange(selection) }

    func show(_ text: String) {
      if hasMarkedText() { inputContext?.discardMarkedText() }
      string = text
      setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
      undoManager?.removeAllActions()
      resized()
    }

    func insert(_ text: String, replacing range: NSRange) {
      if hasMarkedText() { unmarkText() }
      breakUndoCoalescing()
      insertText(text, replacementRange: range)
      breakUndoCoalescing()
    }

    func focus() {
      window?.makeFirstResponder(self)
    }

    func allowEditing(_ allowed: Bool) {
      if isEditable != allowed { isEditable = allowed }
    }

    func height(forWidth width: CGFloat) -> CGFloat {
      guard let layoutManager, let textContainer else { return 0 }

      defer { textContainer.size = CGSize(width: bounds.width, height: .greatestFiniteMagnitude) }
      textContainer.size = CGSize(width: width, height: .greatestFiniteMagnitude)
      layoutManager.ensureLayout(for: textContainer)
      return ceil(layoutManager.usedRect(for: textContainer).height)
    }

    override var acceptableDragTypes: [NSPasteboard.PasteboardType] { [.string] }

    override var readablePasteboardTypes: [NSPasteboard.PasteboardType] { [.string] }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      guard window != nil, !hasTakenFocus else { return }

      hasTakenFocus = true
      focus()
    }

    override func becomeFirstResponder() -> Bool {
      let accepted = super.becomeFirstResponder()
      if accepted { editor?.focusChanged(true) }
      return accepted
    }

    override func resignFirstResponder() -> Bool {
      let accepted = super.resignFirstResponder()
      if accepted { editor?.focusChanged(false) }
      return accepted
    }

    override func didChangeText() {
      super.didChangeText()
      resized()
      editor?.edited()
    }

    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
      super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
      resized()
      editor?.edited()
    }

    override func setSelectedRanges(
      _ ranges: [NSValue], affinity: NSSelectionAffinity, stillSelecting: Bool
    ) {
      super.setSelectedRanges(ranges, affinity: affinity, stillSelecting: stillSelecting)
      editor?.edited()
    }

    override func keyDown(with event: NSEvent) {
      guard isEditable, !hasMarkedText(), let key = FeedEditorKey(event), editor?.press(key) == true else {
        return super.keyDown(with: event)
      }
    }

    override func cancelOperation(_ sender: Any?) {
      editor?.cancel()
    }

    override func scrollToVisible(_ rect: NSRect) -> Bool {
      super.scrollToVisible(rect.insetBy(dx: 0, dy: -Self.caretMargin))
    }

    override func setFrameSize(_ size: NSSize) {
      let grows = size.height > frame.height
      super.setFrameSize(size)
      if grows, editor?.isFocused == true { scrollRangeToVisible(selection) }
    }

    override func insertTab(_ sender: Any?) {
      window?.selectNextKeyView(self)
    }

    override func insertBacktab(_ sender: Any?) {
      window?.selectPreviousKeyView(self)
    }

    private func resized() {
      invalidateIntrinsicContentSize()
    }

    private func followTypingPreferences() {
      isAutomaticSpellingCorrectionEnabled = NSSpellChecker.isAutomaticSpellingCorrectionEnabled
      isAutomaticTextReplacementEnabled = NSSpellChecker.isAutomaticTextReplacementEnabled
      isAutomaticQuoteSubstitutionEnabled = NSSpellChecker.isAutomaticQuoteSubstitutionEnabled
      isAutomaticDashSubstitutionEnabled = NSSpellChecker.isAutomaticDashSubstitutionEnabled
    }
  }
#endif
