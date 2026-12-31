import CodevisorCore
import SwiftUI

struct FeedMediaTile: View {
  let media: ServerFeedMedia
  let open: () -> Void
  @State private var image: OSImage?

  var body: some View {
    Color.clear
      .overlay {
        FeedMediaPicture(media: media, image: $image)
          .scaledToFill()
      }
      .clipped()
      .modifier(FeedMediaButton(media: media, open: open))
  }
}

struct FeedSingleMedia: View {
  private static let placeholderAspectRatio: CGFloat = 16 / 10

  let media: ServerFeedMedia
  let open: () -> Void
  @State private var image: OSImage?

  var body: some View {
    FeedMediaPicture(media: media, image: $image)
      .aspectRatio(aspectRatio, contentMode: .fit)
      .clipShape(.rect(cornerRadius: FeedMediaGrid.cornerRadius))
      .overlay {
        RoundedRectangle(cornerRadius: FeedMediaGrid.cornerRadius)
          .strokeBorder(Color.separatorColor)
      }
      .modifier(FeedMediaButton(media: media, open: open))
      .frame(maxHeight: FeedLayout.mediaHeight, alignment: .leading)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var aspectRatio: CGFloat {
    guard let size = image?.size, size.width > 0, size.height > 0 else { return Self.placeholderAspectRatio }

    return size.width / size.height
  }
}

private struct FeedMediaPicture: View {
  let media: ServerFeedMedia
  @Binding var image: OSImage?
  @Environment(AppEnvironment.self) private var environment

  private var store: FeedMediaStore { .store(for: environment.feed) }

  var body: some View {
    picture
      .task(id: media.id) { await load() }
  }

  @ViewBuilder private var picture: some View {
    if let shown = image ?? store.knownImage(for: media) {
      FeedImage.image(shown)
        .resizable()
    } else {
      Rectangle()
        .fill(.fill.quaternary)
        .overlay {
          Image(systemName: media.isImage ? "photo" : "video")
            .foregroundStyle(.tertiary)
        }
    }
  }

  private func load() async {
    image = store.knownImage(for: media)
    if image == nil { image = await store.preview(for: media) }
    if let sharp = await store.sharpImage(for: media) { image = sharp }
  }
}

private struct FeedMediaButton: ViewModifier {
  let media: ServerFeedMedia
  let open: () -> Void

  func body(content: Content) -> some View {
    content
      .overlay {
        if !media.isImage { VideoPlayBadge() }
      }
      .contentShape(.rect)
      .onTapGesture(perform: open)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(media.name)
      .accessibilityAddTraits(media.isImage ? [.isImage, .isButton] : .isButton)
      .accessibilityAction(.default, open)
  }
}
