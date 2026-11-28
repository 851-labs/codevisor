import CodevisorCore
import CryptoKit
import Foundation

actor AttachmentPreviewDiskCache {
  struct Payload: Sendable {
    let version: String
    let width: CGFloat
    let height: CGFloat
    let thumbnail: Data
  }

  private struct Metadata: Codable {
    let baseKey: String
    let version: String
    let width: Double
    let height: Double
  }

  private struct Entry {
    let thumbnailURL: URL
    let metadataURL: URL
    let size: Int
    let modifiedAt: Date
  }

  private let maximumBytes = 128 * 1_024 * 1_024
  private let maximumEntries = 256
  private let directory: URL

  init() {
    directory =
      CodevisorAppVariant.cacheURL()
      .appendingPathComponent("AttachmentThumbnails-v1", isDirectory: true)
  }

  func load(baseKey: String, expectedVersion: String?) -> Payload? {
    let urls = entryURLs(for: baseKey)
    guard let metadataData = try? Data(contentsOf: urls.metadata),
      let metadata = try? JSONDecoder().decode(Metadata.self, from: metadataData),
      metadata.baseKey == baseKey,
      expectedVersion == nil || metadata.version == expectedVersion,
      metadata.width.isFinite,
      metadata.height.isFinite,
      metadata.width > 0,
      metadata.height > 0,
      let thumbnail = try? Data(contentsOf: urls.thumbnail)
    else { return nil }

    let now = Date()
    try? FileManager.default.setAttributes(
      [.modificationDate: now],
      ofItemAtPath: urls.thumbnail.path
    )
    try? FileManager.default.setAttributes(
      [.modificationDate: now],
      ofItemAtPath: urls.metadata.path
    )
    return Payload(
      version: metadata.version,
      width: metadata.width,
      height: metadata.height,
      thumbnail: thumbnail
    )
  }

  func store(
    baseKey: String,
    version: String,
    width: CGFloat,
    height: CGFloat,
    thumbnail: Data
  ) {
    guard width.isFinite, height.isFinite, width > 0, height > 0 else { return }
    let manager = FileManager.default
    do {
      try manager.createDirectory(at: directory, withIntermediateDirectories: true)
      let urls = entryURLs(for: baseKey)
      let metadata = Metadata(
        baseKey: baseKey,
        version: version,
        width: width,
        height: height
      )
      try thumbnail.write(to: urls.thumbnail, options: .atomic)
      try JSONEncoder().encode(metadata).write(to: urls.metadata, options: .atomic)
      trimIfNeeded()
    } catch {
    }
  }

  private func entryURLs(for baseKey: String) -> (thumbnail: URL, metadata: URL) {
    let digest = SHA256.hash(data: Data(baseKey.utf8))
      .map { String(format: "%02x", $0) }
      .joined()
    return (
      directory.appendingPathComponent("\(digest).thumb"),
      directory.appendingPathComponent("\(digest).json")
    )
  }

  private func trimIfNeeded() {
    let manager = FileManager.default
    let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
    guard
      let files = try? manager.contentsOfDirectory(
        at: directory,
        includingPropertiesForKeys: Array(keys),
        options: [.skipsHiddenFiles]
      )
    else { return }

    var entries: [Entry] = files.compactMap { thumbnailURL in
      guard thumbnailURL.pathExtension == "thumb",
        let values = try? thumbnailURL.resourceValues(forKeys: keys)
      else { return nil }
      return Entry(
        thumbnailURL: thumbnailURL,
        metadataURL: thumbnailURL.deletingPathExtension().appendingPathExtension("json"),
        size: values.fileSize ?? 0,
        modifiedAt: values.contentModificationDate ?? .distantPast
      )
    }
    var totalBytes = entries.reduce(0) { $0 + $1.size }
    guard entries.count > maximumEntries || totalBytes > maximumBytes else { return }
    entries.sort { $0.modifiedAt < $1.modifiedAt }
    while entries.count > maximumEntries || totalBytes > maximumBytes {
      let evicted = entries.removeFirst()
      totalBytes -= evicted.size
      try? manager.removeItem(at: evicted.thumbnailURL)
      try? manager.removeItem(at: evicted.metadataURL)
    }
  }
}
