import CodevisorCore
import SwiftUI

struct FeedDraftMediaStrip: View {
  let attachments: ComposerAttachments

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(attachments.items) { item in
          FeedDraftMediaTile(
            item: item, remove: { attachments.removeAttachment(id: item.id) },
            retry: { attachments.retryAttachment(id: item.id) })
        }
      }
    }
    .scrollIndicators(.never)
  }
}

private struct FeedDraftMediaTile: View {
  private static let side: CGFloat = 76

  let item: ComposerAttachment
  let remove: () -> Void
  let retry: () -> Void
  @State private var thumbnail: OSImage?

  var body: some View {
    Color.clear
      .frame(width: Self.side, height: Self.side)
      .background(.fill.quaternary)
      .overlay {
        if let thumbnail { FeedImage.image(thumbnail).resizable().scaledToFill() }
      }
      .overlay { status }
      .clipShape(.rect(cornerRadius: 10))
      .overlay(alignment: .topTrailing) { removeButton }
      .task(id: item.fileURL) { await loadThumbnail() }
      .accessibilityElement(children: .contain)
      .accessibilityLabel(item.name)
  }

  @ViewBuilder private var status: some View {
    switch item.state {
    case .loading, .uploading:
      ProgressView().controlSize(.small)
    case let .failed(message):
      Button("Try Again", systemImage: "arrow.clockwise.circle.fill", action: retry)
        .labelStyle(.iconOnly)
        .buttonStyle(.plain)
        .font(.title2)
        .foregroundStyle(.white, .red)
        .help(message)
    case .uploaded:
      if item.isVideo { VideoPlayBadge() }
    }
  }

  private var removeButton: some View {
    Button("Remove", systemImage: "xmark.circle.fill", action: remove)
      .labelStyle(.iconOnly)
      .buttonStyle(.plain)
      .foregroundStyle(.white, .black.opacity(0.6))
      .padding(4)
  }

  private func loadThumbnail() async {
    guard let url = item.fileURL else { return }

    thumbnail = await attachmentPreviewImage(fileURL: url, isVideo: item.isVideo, isPDF: false)
  }
}
