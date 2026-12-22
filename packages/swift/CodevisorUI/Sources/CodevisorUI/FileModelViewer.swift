import CodevisorCore
import SwiftUI

struct FileModelViewer: View {
  let document: FileDocumentModel
  let format: FileModelFormat
  let client: any CodevisorServerClienting
  let size: Int
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.fileMarkupSource) private var markupSource
  @State private var capture = FileModelCapture()
  @State private var phase = Phase.loading

  private enum Phase {
    case loading
    case ready(String)
    case failed(String)
  }

  private var resources: FileModelResources {
    let text = document.snapshot?.content == nil ? nil : document.text
    return FileModelResources(path: document.path, format: format, text: text)
  }

  var body: some View {
    Group {
      switch phase {
      case .loading:
        ProgressView("Loading 3D model…")
      case let .ready(page):
        FileHTMLWebView(
          text: page, isActive: scenePhase == .active,
          makeResources: { resources.handler(page: page, client: client) },
          configure: { configuration in
            if markupSource != nil { capture.install(in: configuration) }
          }
        )
        .id(document.path)
        .modifier(
          FileMarkupCapture(
            ready: capture.isReady,
            choices: { [capture] in
              [FileMarkupSource.Choice(adjustment: .model, capture: capture.snapshot)]
            }))
      case let .failed(message):
        ContentUnavailableView("Preview unavailable", systemImage: "cube", description: Text(message))
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .task(id: document.path) { await load() }
  }

  private func load() async {
    guard size <= FileMediaPreview.byteLimit else {
      phase = .failed("This file is too large to preview here.")
      return
    }
    do {
      phase = .ready(try await FileModelResources.page(for: format))
    } catch {
      if !isTaskCancellation(error) { phase = .failed("The 3D viewer could not be loaded.") }
    }
  }
}
