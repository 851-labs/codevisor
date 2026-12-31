import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorAttachments: View {
  let subject: ChatInspectorSubject
  let tab: WorkspaceInspectorTab
  let isActive: Bool
  let model: WorkspaceInspectorMediaModel
  @State private var hasLoaded = false

  private var isMedia: Bool { tab == .media }
  private var isEmpty: Bool { isMedia ? model.media.isEmpty : model.links.isEmpty }
  private var phase: WorkspaceInspectorMediaModel.Phase { isMedia ? model.mediaPhase : model.linksPhase }
  private var refreshesEmptyPage: Bool { isEmpty && hasLoaded && phase == .loading }
  private var hasMore: Bool { isMedia ? model.hasMoreMedia : model.hasMoreLinks }

  var body: some View {
    List {
      if !isEmpty {
        if isMedia { gallery } else { ForEach(model.links, content: row) }
      }
      status
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
    .onChange(of: phase) { _, phase in
      if phase == .loaded { hasLoaded = true }
    }
    .task(id: isActive) {
      guard isActive || phase == .idle else { return }
      await model.reload(tab, workspaceId: subject.workspaceId, client: subject.client)
    }
  }

  private func row(_ link: ServerWorkspaceLink) -> some View {
    Link(destination: link.url) {
      Label {
        VStack(alignment: .leading) {
          Text(link.title ?? link.url.host() ?? link.url.absoluteString)
            .foregroundStyle(.primary).lineLimit(2)
          Text(link.url.absoluteString)
            .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
        }
      } icon: {
        Image(systemName: "link")
      }
    }
  }

  private var gallery: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 3)], spacing: 3) {
      ForEach(model.media) { item in
        ChatInspectorMediaTile(file: ChatInspectorSubject.preview(item))
      }
    }
    .environment(\.attachmentImages, subject.controller.map(SessionAttachmentImages.store(for:)))
    .listRowInsets(EdgeInsets())
    .listRowBackground(Color.clear)
  }

  private var emptyDescription: String {
    if subject.bot != nil {
      return isMedia ? "Images and videos from this bot appear here." : "Links from this bot appear here."
    }
    return isMedia ? "Images and videos from this workspace appear here." : "Links from this workspace appear here."
  }

  @ViewBuilder private var status: some View {
    switch refreshesEmptyPage ? .loaded : phase {
    case .idle, .loading:
      ProgressView().frame(maxWidth: .infinity)
    case let .failed(message):
      ContentUnavailableView {
        Label("Couldn’t Load \(tab.title)", systemImage: "exclamationmark.triangle")
      } description: {
        Text(message)
      } actions: {
        Button("Try Again") {
          Task { await model.reload(tab, workspaceId: subject.workspaceId, client: subject.client) }
        }
      }
    case .loaded:
      if isEmpty {
        ContentUnavailableView(
          "No \(tab.title)", systemImage: tab.systemImage,
          description: Text(emptyDescription))
      } else if hasMore {
        Button("Load More") {
          Task {
            if isMedia { await model.loadMoreMedia() } else { await model.loadMoreLinks() }
          }
        }
        .frame(maxWidth: .infinity)
      }
    }
  }
}

private struct ChatInspectorMediaTile: View {
  let file: PreviewFile
  @Environment(\.attachmentImages) private var images
  @Environment(\.fileOpener) private var opener
  @State private var image: UIImage?

  var body: some View {
    Button {
      opener?.open(ViewableFile(file))
    } label: {
      Rectangle()
        .fill(.quaternary)
        .aspectRatio(1, contentMode: .fit)
        .overlay {
          if let image {
            Image(uiImage: image).resizable().scaledToFill()
          } else {
            Image(systemName: "photo").foregroundStyle(.secondary)
          }
        }
        .overlay {
          if file.isVideo { VideoPlayBadge() }
        }
        .clipped()
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(file.name)
    .fileContextMenu(ViewableFile(file))
    .task(id: file.id) {
      guard let images else { return }
      if let cached = await images.cachedPreview(for: file) { image = cached.image }
      if let loaded = await images.image(for: file), !Task.isCancelled { image = loaded.image }
    }
  }
}
