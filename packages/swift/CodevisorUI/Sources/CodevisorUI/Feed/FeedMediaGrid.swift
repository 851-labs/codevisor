import CodevisorCore
import SwiftUI

struct FeedMediaGrid: View {
  static let cornerRadius: CGFloat = 12
  private static let gap: CGFloat = 3

  let post: ServerFeedPost
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.fileLightbox) private var lightbox

  private var media: [ServerFeedMedia] { post.media }

  var body: some View {
    if media.count == 1 {
      FeedSingleMedia(media: media[0], open: { open(media[0]) })
    } else {
      grid
        .aspectRatio(16 / 9, contentMode: .fit)
        .clipShape(.rect(cornerRadius: Self.cornerRadius))
    }
  }

  private var grid: some View {
    HStack(spacing: Self.gap) {
      ForEach(columns, id: \.first?.id) { column in
        VStack(spacing: Self.gap) {
          ForEach(column) { item in
            FeedMediaTile(media: item, open: { open(item) })
          }
        }
      }
    }
  }

  private var columns: [[ServerFeedMedia]] {
    switch media.count {
    case 3: [[media[0]], [media[1], media[2]]]
    case 4: [[media[0], media[2]], [media[1], media[3]]]
    default: media.map { [$0] }
    }
  }

  private func open(_ item: ServerFeedMedia) {
    guard let lightbox, let machineId = environment.feed.mediaMachine(for: item.fileId, in: post) else { return }

    let site = FileOpener.Site(
      rootPath: "/", machineId: machineId, client: environment.machines.client(for: machineId))
    var opener = FileOpener(identity: HandlerIdentity(item.fileId), site: site, lightbox: lightbox)
    let group = media.map { ViewableFile($0.previewFile) }
    let store = FeedMediaStore.store(for: environment.feed)
    opener.siblings = { _ in group }
    opener.poster = { file in
      media.first { $0.previewFile == file.machineFile }.flatMap(store.knownImage)
    }
    opener.preview(ViewableFile(item.previewFile))
  }
}
