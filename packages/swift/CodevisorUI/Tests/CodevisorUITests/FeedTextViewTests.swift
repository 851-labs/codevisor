#if os(macOS)
  import AppKit
  import Testing

  @testable import CodevisorUI

  @MainActor
  @Suite("Feed selectable text")
  struct FeedTextViewTests {
    private let paragraph = AttributedString(String(repeating: "Words that wrap over several lines. ", count: 20))

    @Test("Measuring another width leaves the text wrapped to the width it's shown at")
    func measuringKeepsTheShownWidth() throws {
      let view = FeedTextView.make()
      view.show(paragraph)
      let height = view.height(forWidth: 500)
      view.frame = NSRect(x: 0, y: 0, width: 500, height: height)

      let narrow = view.height(forWidth: 120)

      let layout = try #require(view.layoutManager)
      let container = try #require(view.textContainer)
      layout.ensureLayout(for: container)
      #expect(narrow > height)
      #expect(ceil(layout.usedRect(for: container).height) == height)
    }
  }
#endif
