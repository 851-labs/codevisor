#if os(macOS)
  import AppKit

  @MainActor
  final class FeedClickTiming {
    private static let longestWait = Duration.milliseconds(250)

    private var pending: Task<Void, Never>?

    func runUnlessClickedAgain(_ action: @escaping () -> Void) {
      cancel()
      pending = Task {
        do { try await Task.sleep(for: min(.seconds(NSEvent.doubleClickInterval), Self.longestWait)) } catch { return }
        action()
      }
    }

    func cancel() {
      pending?.cancel()
      pending = nil
    }
  }
#endif
