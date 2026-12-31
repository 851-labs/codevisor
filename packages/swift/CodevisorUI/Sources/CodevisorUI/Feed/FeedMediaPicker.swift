import CodevisorCore
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct FeedMediaPicker: View {
  let draft: FeedDraft
  #if os(macOS)
    @State private var isPresented = false
  #else
    @State private var picked: [PhotosPickerItem] = []
  #endif

  var body: some View {
    picker
      .disabled(draft.mediaLeft == 0 || draft.isPosting)
  }

  @ViewBuilder private var picker: some View {
    #if os(macOS)
      Button("Add Photo or Video", systemImage: "photo") { isPresented = true }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .help("Add Photo or Video")
        .fileImporter(
          isPresented: $isPresented, allowedContentTypes: [.image, .movie], allowsMultipleSelection: true
        ) { result in
          if case let .success(urls) = result { draft.attach(urls) }
        }
    #else
      PhotosPicker(selection: $picked, maxSelectionCount: draft.mediaLeft, matching: .any(of: [.images, .videos])) {
        Label("Add Photo or Video", systemImage: "photo")
          .labelStyle(.iconOnly)
          .font(.title3)
          .frame(minWidth: 44, minHeight: 36, alignment: .leading)
      }
      .onChange(of: picked) { _, items in
        picked = []
        for item in items { attach(item) }
      }
    #endif
  }

  #if os(iOS)
    private func attach(_ item: PhotosPickerItem) {
      let type = item.supportedContentTypes.first
      let isVideo = type?.conforms(to: .movie) == true
      draft.attachments.attachLoading(
        name: isVideo ? "Video" : "Photo", mimeType: type?.preferredMIMEType ?? (isVideo ? "video/mp4" : "image/jpeg"),
        kind: isVideo ? .file : .image
      ) { id, files in
        guard let picked = try await item.loadTransferable(type: PickedMediaFile.self) else {
          throw CocoaError(.fileReadUnknown)
        }
        defer { picked.discard() }
        let type = UTType(filenameExtension: picked.url.pathExtension)
        let name = picked.url.lastPathComponent
        return LoadedAttachmentFile(
          fileURL: try files.stageCopy(of: picked.url, id: id, name: name), name: name,
          mimeType: type?.preferredMIMEType ?? "application/octet-stream",
          kind: type?.conforms(to: .image) == true ? .image : .file)
      }
    }
  #endif
}
