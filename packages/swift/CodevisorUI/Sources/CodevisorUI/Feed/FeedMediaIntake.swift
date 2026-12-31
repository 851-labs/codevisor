import CodevisorCore
import SwiftUI

struct FeedMediaIntake: ViewModifier {
  let draft: FeedDraft
  let isFocused: Bool

  func body(content: Content) -> some View {
    #if os(macOS)
      content
        .dropDestination(for: URL.self) { urls, _ in
          draft.attach(urls)
          return !urls.isEmpty
        }
        .modifier(FeedPasteMonitor(draft: draft, isActive: isFocused))
    #else
      content
    #endif
  }
}

#if os(macOS)
  private struct FeedPasteMonitor: ViewModifier {
    let draft: FeedDraft
    let isActive: Bool
    @State private var monitor: Any?

    func body(content: Content) -> some View {
      content
        .onChange(of: isActive, initial: true) { _, isActive in
          stop()
          if isActive { start() }
        }
        .onDisappear(perform: stop)
    }

    private func start() {
      monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
        guard event.isPaste, FeedPasteboard.attach(to: draft) else { return event }

        return nil
      }
    }

    private func stop() {
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
    }
  }

  extension NSEvent {
    fileprivate var isPaste: Bool {
      modifierFlags.intersection(.deviceIndependentFlagsMask) == .command && charactersIgnoringModifiers == "v"
    }
  }

  @MainActor
  private enum FeedPasteboard {
    static func attach(to draft: FeedDraft) -> Bool {
      let pasteboard = NSPasteboard.general
      if let urls = fileURLs(on: pasteboard), !urls.isEmpty {
        draft.attach(urls)
        return true
      }
      guard pasteboard.availableType(from: [.string]) == nil, let png = png(on: pasteboard) else { return false }

      draft.attachImage(png, mimeType: "image/png")
      return true
    }

    private static func fileURLs(on pasteboard: NSPasteboard) -> [URL]? {
      pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]
    }

    private static func png(on pasteboard: NSPasteboard) -> Data? {
      if let png = pasteboard.data(forType: .png) { return png }
      return pasteboard.data(forType: .tiff).flatMap(NSBitmapImageRep.init)?
        .representation(using: .png, properties: [:])
    }
  }
#endif
