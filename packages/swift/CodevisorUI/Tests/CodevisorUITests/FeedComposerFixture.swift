#if os(macOS)
  import AppKit
  import CodevisorClient
  import CodevisorTestSupport
  import SwiftUI
  import Testing

  @testable import CodevisorCore
  @testable import CodevisorUI

  @MainActor
  final class FeedComposerFixture {
    let environment: AppEnvironment
    let draft: FeedDraft
    let feedEditor: FeedEditor
    private let window = FeedComposerWindow(
      contentRect: NSRect(x: 0, y: 0, width: 520, height: 300), styleMask: .titled, backing: .buffered, defer: false)

    init(continuing text: String = "") async throws {
      _ = NSApplication.shared
      let preferences = ClientPreferences()
      environment = AppEnvironment(
        configCache: ConfigOptionCache(store: InMemoryStore()), settings: AppSettingsModel(store: InMemoryStore()),
        machineClientFactory: { _ in
          CodevisorServerClient(config: CodevisorServerConfig(requestTransport: FeedServerStub()))
        },
        preferences: preferences)
      await environment.feed.activate()
      await environment.feed.loadPeople()
      draft = environment.feed.draft()
      draft.text = text
      feedEditor = FeedEditor(draft: draft)
      window.isReleasedWhenClosed = false
      window.contentView = NSHostingView(
        rootView: FeedComposer(editor: feedEditor, prompt: "Post an update").environment(environment))
      update()
      await window.waitForEditor()
      update()
    }

    var editor: NSTextView {
      get throws { try #require(window.firstResponder as? NSTextView) }
    }

    func type(_ text: String) throws {
      for character in text { try press(String(character)) }
    }

    func pressTab() throws { try press("\t", keyCode: 48) }

    func pressEscape() throws { try press("\u{1B}", keyCode: 53) }

    func update() { window.contentView?.layoutSubtreeIfNeeded() }

    func close() {
      window.contentView = nil
      window.close()
    }

    private func press(_ characters: String, keyCode: UInt16 = 0) throws {
      let event = try #require(
        NSEvent.keyEvent(
          with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
          context: nil, characters: characters, charactersIgnoringModifiers: characters, isARepeat: false,
          keyCode: keyCode))
      window.sendEvent(event)
    }
  }

  @MainActor
  private final class FeedComposerWindow: NSWindow {
    private let changed = TestSignal()

    override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
      let accepted = super.makeFirstResponder(responder)
      changed.signal()
      return accepted
    }

    func waitForEditor() async {
      await changed.cancellableWait { firstResponder is NSTextView }
    }
  }
#endif
