import CodevisorCore
import Foundation

@MainActor
final class FeedMediaStore {
  private static let stores = NSMapTable<FeedModel, FeedMediaStore>.weakToStrongObjects()

  private let previews: AttachmentImageStore
  private let sharp = NSCache<NSString, OSImage>()

  static func store(for feed: FeedModel) -> FeedMediaStore {
    if let store = stores.object(forKey: feed) { return store }

    let store = FeedMediaStore(feed: feed)
    stores.setObject(store, forKey: feed)
    return store
  }

  private init(feed: FeedModel) {
    sharp.totalCostLimit = 128 * 1_024 * 1_024
    previews = AttachmentImageStore(
      namespace: "feed",
      fetch: { [weak feed] source in
        try await Self.read(source, from: feed) { client, id in try await client.fileData(id: id) }
      },
      fetchPreview: { [weak feed] source in
        try await Self.read(source, from: feed) { client, id in try await client.filePreview(id: id) }
      },
      version: { $0.cacheKey }
    )
  }

  func knownImage(for media: ServerFeedMedia) -> OSImage? {
    sharp.object(forKey: media.fileId as NSString) ?? previews.memoryPreview(for: media.previewFile)?.image
  }

  func preview(for media: ServerFeedMedia) async -> OSImage? {
    await previews.image(for: media.previewFile)?.image
  }

  func sharpImage(for media: ServerFeedMedia) async -> OSImage? {
    let key = media.fileId as NSString
    if let known = sharp.object(forKey: key) { return known }
    guard media.isImage, let data = try? await previews.data(for: media.previewFile.source),
      let decoded = await FeedImageDecoder.decode(data)
    else { return nil }

    sharp.setObject(decoded.image, forKey: key, cost: decoded.bytes)
    return decoded.image
  }

  private static func read(
    _ source: PreviewFile.Source, from feed: FeedModel?,
    _ read: (any CodevisorServerClienting, String) async throws -> Data
  ) async throws -> Data {
    guard let feed, case let .attachment(id) = source else { throw CodevisorServerClientError.invalidResponse }

    return try await feed.readMedia(id) { try await read($0, id) }
  }
}

extension ServerFeedMedia {
  var isImage: Bool { mimeType.hasPrefix("image/") }

  var previewFile: PreviewFile {
    PreviewFile(
      source: .attachment(fileId: fileId), name: name, mimeType: mimeType, kind: isImage ? .image : .file)
  }
}
