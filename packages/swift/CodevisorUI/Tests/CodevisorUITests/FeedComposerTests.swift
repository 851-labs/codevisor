#if os(macOS)
  import AppKit
  import Testing

  @testable import CodevisorCore
  @testable import CodevisorUI

  @MainActor
  @Suite("Typing in the feed composer", .serialized, .timeLimit(.minutes(1)))
  struct FeedComposerTests {
    @Test("Typing on right after picking a suggested name continues behind the name")
    func typingAfterPickingAName() async throws {
      let composer = try await FeedComposerFixture()
      defer { composer.close() }
      try composer.type("Thanks @sno")
      composer.update()

      try composer.pressTab()
      try composer.type("and then some")

      #expect(composer.draft.text == "Thanks @snow-lobby and then some")
      #expect(try composer.editor.string == composer.draft.text)
      #expect(try composer.editor.selectedRange() == NSRange(location: 32, length: 0))
    }

    @Test("A draft continues at its end, whatever characters it has", arguments: ["It’s on – 😀", "Plain"])
    func continuingADraft(text: String) async throws {
      let composer = try await FeedComposerFixture(continuing: text)
      defer { composer.close() }

      try composer.type(" more")

      #expect(composer.draft.text == text + " more")
    }

    @Test("What an input method is composing stays while the feed changes around it")
    func composingWhileTheFeedChanges() async throws {
      let composer = try await FeedComposerFixture(continuing: "Hello world")
      defer { composer.close() }
      let editor = try composer.editor
      editor.setSelectedRange(NSRange(location: 6, length: 0))
      editor.setMarkedText(
        "ni", selectedRange: NSRange(location: 2, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0)
      )

      await composer.environment.feed.receive(.post(.arriving), from: CodevisorMachine.local.id)
      await composer.environment.feed.loadPeople()
      composer.update()
      #expect(editor.hasMarkedText())
      editor.insertText("你", replacementRange: NSRange(location: NSNotFound, length: 0))

      #expect(composer.draft.text == "Hello 你world")
      #expect(editor.selectedRange() == NSRange(location: 7, length: 0))
    }

    @Test("A refused post leaves everything typed, and typing goes on where it was")
    func refusedPost() async throws {
      let composer = try await FeedComposerFixture(continuing: "Ship it")
      defer { composer.close() }
      try composer.editor.setSelectedRange(NSRange(location: 4, length: 0))

      #expect(await composer.draft.post() == nil)
      composer.update()
      #expect(composer.draft.failure != nil)
      try composer.type("s")

      #expect(composer.draft.text == "Ships it")
    }
  }

  extension ServerFeedPost {
    fileprivate static let arriving = ServerFeedPost(
      id: "other", rootId: "other", machineId: "m", author: .user, text: "Meanwhile",
      createdAt: "2026-01-01T00:00:00.000Z")
  }
#endif
