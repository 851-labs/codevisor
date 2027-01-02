@MainActor
final class ScreenCaptureEndings {
  private var last: Task<Void, Never>?

  func add(_ end: @escaping @MainActor () async -> Void) {
    let previous = last
    last = Task {
      await previous?.value
      await end()
    }
  }

  func settled() async { await last?.value }
}
