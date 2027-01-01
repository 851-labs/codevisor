import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorFiles: View {
  private struct Load: Equatable {
    let directory: String
    let isActive: Bool
  }

  let directory: String
  let client: any CodevisorServerClienting
  var isActive = true
  @Environment(\.fileOpener) private var opener
  @State private var listing: Result<ServerFileListing, Error>?

  var body: some View {
    List {
      switch listing {
      case .none:
        ProgressView("Loading files…")
      case let .failure(error):
        ContentUnavailableView {
          Label("Couldn’t Load Files", systemImage: "wifi.exclamationmark")
        } description: {
          Text(error.localizedDescription)
        } actions: {
          Button("Try Again") { Task { await load() } }
        }
      case let .success(folder):
        if folder.entries.isEmpty {
          ContentUnavailableView("Empty Folder", systemImage: "folder")
        }
        ForEach(folder.entries) { entry in
          row(entry)
        }
      }
    }
    .task(id: Load(directory: directory, isActive: isActive)) {
      if isActive || listing == nil { await load() }
    }
  }

  @ViewBuilder private func row(_ entry: ServerFileEntry) -> some View {
    let label = Label {
      Text(entry.name).lineLimit(1).truncationMode(.middle)
    } icon: {
      FileIcon(path: entry.path, isDirectory: entry.isDirectory, size: 22)
    }
    if entry.isDirectory {
      NavigationLink {
        ChatInspectorFiles(directory: entry.path, client: client)
          .navigationTitle(entry.name)
          .environment(\.fileOpener, opener)
      } label: {
        label
      }
    } else {
      let file = ViewableFile(PreviewFile(serverPath: entry.path))
      Button {
        opener?.open(file)
      } label: {
        label
      }
      .foregroundStyle(.primary)
      .fileContextMenu(file)
    }
  }

  private func load() async {
    do {
      let folder = try await client.fileEntries(path: directory, showHidden: true)
      if !Task.isCancelled { listing = .success(folder) }
    } catch {
      if !Task.isCancelled { listing = .failure(error) }
    }
  }
}
