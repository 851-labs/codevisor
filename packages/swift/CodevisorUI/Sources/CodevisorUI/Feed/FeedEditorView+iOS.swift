#if os(iOS)
  import CodevisorCore
  import UIKit

  final class FeedEditorView: UITextView {
    weak var editor: FeedEditor?
    private var allowsEditing = true
    private var hasTakenFocus = false

    static func make(for editor: FeedEditor) -> FeedEditorView {
      let view = FeedEditorView(usingTextLayoutManager: false)
      view.isScrollEnabled = false
      view.backgroundColor = .clear
      view.font = FeedEditorFont.native
      view.adjustsFontForContentSizeCategory = true
      view.textContainerInset = .zero
      view.textContainer.lineFragmentPadding = 0
      view.delegate = view
      view.editor = editor
      editor.view = view
      return view
    }

    var typedText: String { text ?? "" }

    var selection: NSRange { selectedRange }

    var caret: Int { NSMaxRange(selection) }

    func show(_ text: String) {
      self.text = text
      selectedRange = NSRange(location: (text as NSString).length, length: 0)
      invalidateIntrinsicContentSize()
    }

    func insert(_ text: String, replacing range: NSRange) {
      if markedTextRange != nil { unmarkText() }
      guard let start = position(from: beginningOfDocument, offset: range.location),
        let end = position(from: start, offset: range.length), let replaced = textRange(from: start, to: end)
      else { return }

      replace(replaced, withText: text)
      selectedRange = NSRange(location: range.location + (text as NSString).length, length: 0)
      textViewDidChange(self)
    }

    func focus() {
      becomeFirstResponder()
    }

    func allowEditing(_ allowed: Bool) {
      allowsEditing = allowed
    }

    func height(forWidth width: CGFloat) -> CGFloat {
      ceil(sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil, !hasTakenFocus else { return }

      hasTakenFocus = true
      focus()
    }

    override var keyCommands: [UIKeyCommand]? {
      guard markedTextRange == nil else { return super.keyCommands }

      return (super.keyCommands ?? [])
        + FeedEditorKey.commands(choosingName: editor?.names.isEmpty == false)
        .map { input, modifiers in
          let command = UIKeyCommand(input: input, modifierFlags: modifiers, action: #selector(press))
          command.wantsPriorityOverSystemBehavior = true
          return command
        }
    }

    @objc private func press(_ command: UIKeyCommand) {
      guard allowsEditing, let key = command.input.flatMap(FeedEditorKey.init) else { return }

      _ = editor?.press(key)
    }
  }

  extension FeedEditorView: UITextViewDelegate {
    func textView(
      _ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String
    ) -> Bool {
      allowsEditing
    }

    func textViewDidChange(_ textView: UITextView) {
      invalidateIntrinsicContentSize()
      editor?.edited()
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
      editor?.edited()
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
      editor?.focusChanged(true)
    }

    func textViewDidEndEditing(_ textView: UITextView) {
      editor?.focusChanged(false)
    }
  }

  extension FeedEditorKey {
    init?(input: String) {
      guard let key = Self.inputs[input] else { return nil }
      self = key
    }

    static func commands(choosingName: Bool) -> [(input: String, modifiers: UIKeyModifierFlags)] {
      let choosing = inputs.filter { $0.value != .send && $0.value != .escape }.map { ($0.key, UIKeyModifierFlags()) }
      return [("\r", []), ("\r", .command), (UIKeyCommand.inputEscape, UIKeyModifierFlags())]
        + (choosingName ? choosing : [])
    }

    private static let inputs: [String: FeedEditorKey] = [
      "\r": .send, "\t": .tab, UIKeyCommand.inputUpArrow: .up, UIKeyCommand.inputDownArrow: .down,
      UIKeyCommand.inputEscape: .escape,
    ]
  }
#endif
