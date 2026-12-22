import CodevisorCore
import SwiftUI

struct FileMediaPreview: View {
  let path: String
  let client: any CodevisorServerClienting
  let size: Int
  var showsPDF = false
  @State private var url: URL?
  @State private var error: String?

  static let byteLimit = 100 * 1024 * 1024

  private var name: String { FileDocumentLocation.name(path) }

  var body: some View {
    Group {
      if !FilePreviewKind.hasSystemPreview(name: name) {
        FileNoPreview(name: name)
      } else if let url, showsPDF {
        FilePDFPreview(url: url).id(url)
      } else if let url {
        NativeFilePreview(url: url)
      } else if let error {
        ContentUnavailableView("Preview unavailable", systemImage: "doc", description: Text(error))
      } else {
        ProgressView("Loading preview…")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .task(id: path) { await load() }
  }

  private func load() async {
    url = nil
    error = nil
    guard FilePreviewKind.hasSystemPreview(name: name) else { return }
    guard size <= Self.byteLimit else { return error = "This file is too large to preview here." }
    do {
      url = try await FileMaterializer.url(path: path, client: client)
    } catch {
      if !isTaskCancellation(error) { self.error = serverErrorMessage(error) }
    }
  }
}

private struct FileNoPreview: View {
  let name: String

  var body: some View {
    ContentUnavailableView {
      Label {
        Text(name)
      } icon: {
        FileIcon(path: name, size: 44)
      }
    } description: {
      Text("There is no preview for this kind of file.")
    }
  }
}
