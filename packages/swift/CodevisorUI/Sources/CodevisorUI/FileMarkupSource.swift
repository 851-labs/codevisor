import SwiftUI

@MainActor @Observable
final class FileMarkupSource {
  typealias Capture = @MainActor () async -> FileMarkupSnapshot?
  typealias Choices = @MainActor () -> [Choice]

  enum Adjustment {
    case video(FileVideoFrame)
    case model
  }

  struct Choice {
    var title = ""
    var adjustment: Adjustment?
    let capture: Capture
  }

  private var registration: (id: UUID, choices: Choices)?
  var choices: Choices? { registration?.choices }

  func register(_ id: UUID, choices: @escaping Choices) {
    registration = (id, choices)
  }

  func remove(_ id: UUID) {
    if registration?.id == id { registration = nil }
  }
}

extension EnvironmentValues {
  @Entry var fileMarkupSource: FileMarkupSource?
}

struct FileMarkupCapture: ViewModifier {
  @Environment(\.fileMarkupSource) private var source
  @State private var id = UUID()
  private let ready: Bool
  private let choices: FileMarkupSource.Choices

  init(ready: Bool = true, capture: @escaping FileMarkupSource.Capture) {
    self.ready = ready
    choices = { [FileMarkupSource.Choice(capture: capture)] }
  }

  init(ready: Bool = true, choices: @escaping FileMarkupSource.Choices) {
    self.ready = ready
    self.choices = choices
  }

  func body(content: Content) -> some View {
    content
      .onAppear(perform: update)
      .onChange(of: ready) { update() }
      .onDisappear { source?.remove(id) }
  }

  private func update() {
    if ready {
      source?.register(id, choices: choices)
    } else {
      source?.remove(id)
    }
  }
}
