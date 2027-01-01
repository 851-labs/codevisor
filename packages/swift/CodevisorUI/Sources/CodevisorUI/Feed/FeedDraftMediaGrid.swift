import CodevisorCore
import SwiftUI

struct FeedDraftMediaGrid: View {
  private static let gap: CGFloat = 8
  private static let tallest: CGFloat = 300
  private static let tileHeight: CGFloat = 200

  let attachments: ComposerAttachments

  private var items: [ComposerAttachment] { attachments.items }

  var body: some View {
    if items.count == 1 {
      tile(items[0], shape: .natural(tallest: Self.tallest))
    } else {
      LazyVGrid(columns: columns, spacing: Self.gap) {
        ForEach(items) { tile($0, shape: .filled(height: Self.tileHeight)) }
      }
    }
  }

  private var columns: [GridItem] {
    Array(repeating: GridItem(.flexible(), spacing: Self.gap), count: 2)
  }

  private func tile(_ item: ComposerAttachment, shape: FeedDraftMediaShape) -> some View {
    FeedDraftMediaTile(
      item: item, shape: shape, remove: { attachments.removeAttachment(id: item.id) },
      retry: { attachments.retryAttachment(id: item.id) })
  }
}

private enum FeedDraftMediaShape {
  case natural(tallest: CGFloat)
  case filled(height: CGFloat)
}

private struct FeedDraftMediaTile: View {
  private static let placeholderHeight: CGFloat = 200

  let item: ComposerAttachment
  let shape: FeedDraftMediaShape
  let remove: () -> Void
  let retry: () -> Void
  @State private var thumbnail: OSImage?

  var body: some View {
    picture
      .overlay { status }
      .clipShape(.rect(cornerRadius: FeedMediaGrid.cornerRadius))
      .overlay(alignment: .topTrailing) { removeButton }
      .task(id: item.fileURL) { await loadThumbnail() }
      .accessibilityElement(children: .contain)
      .accessibilityLabel(item.name)
  }

  @ViewBuilder private var picture: some View {
    switch shape {
    case let .natural(tallest):
      if let thumbnail {
        FeedImage.image(thumbnail).resizable().scaledToFit().frame(maxHeight: tallest)
      } else {
        empty(height: Self.placeholderHeight)
      }
    case let .filled(height):
      empty(height: height)
        .overlay {
          if let thumbnail { FeedImage.image(thumbnail).resizable().scaledToFill() }
        }
    }
  }

  private func empty(height: CGFloat) -> some View {
    Rectangle()
      .fill(.fill.quaternary)
      .frame(maxWidth: .infinity)
      .frame(height: height)
  }

  @ViewBuilder private var status: some View {
    switch item.state {
    case .loading, .uploading:
      ProgressView().controlSize(.small)
    case let .failed(message):
      Button("Try Again", systemImage: "arrow.clockwise.circle.fill", action: retry)
        .labelStyle(.iconOnly)
        .buttonStyle(.plain)
        .font(.title)
        .foregroundStyle(.white, .red)
        .help(message)
    case .uploaded:
      if item.isVideo { VideoPlayBadge() }
    }
  }

  private var removeButton: some View {
    Button(action: remove) {
      Image(systemName: "xmark")
        .font(.system(size: 12, weight: .bold))
        .foregroundStyle(.white)
        .frame(width: 28, height: 28)
        .background(.black.opacity(0.65), in: .circle)
        .contentShape(.circle)
    }
    .buttonStyle(.plain)
    .padding(8)
    .help("Remove")
    .accessibilityLabel("Remove")
  }

  private func loadThumbnail() async {
    guard let url = item.fileURL else { return }

    thumbnail = await attachmentPreviewImage(fileURL: url, isVideo: item.isVideo, isPDF: false)
  }
}
