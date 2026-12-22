import AVFoundation
import CodevisorCore
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

#if canImport(AppKit)
  import AppKit
#elseif canImport(UIKit)
  import PDFKit
  import UIKit
#endif

public struct AttachmentPreviewImage: @unchecked Sendable {
  public let image: OSImage
  public let aspectRatio: CGFloat
  public let version: String
}

private final class AttachmentPreviewBox {
  let value: AttachmentPreviewImage

  init(_ value: AttachmentPreviewImage) {
    self.value = value
  }
}

@MainActor
@Observable
public final class AttachmentImageStore {
  public typealias Fetch = (PreviewFile.Source) async throws -> Data
  public typealias Version = (PreviewFile.Source) async throws -> String?
  public typealias FetchPrefix = (PreviewFile.Source, Int) async throws -> Data

  private static let memory: NSCache<NSString, AttachmentPreviewBox> = {
    let cache = NSCache<NSString, AttachmentPreviewBox>()
    cache.countLimit = 96
    cache.totalCostLimit = 64 * 1_024 * 1_024
    return cache
  }()

  private static var inFlight: [String: Task<AttachmentPreviewOutcome, Never>] = [:]
  private static let maximumPreviewBytes = 1024 * 1024
  private static let disk = AttachmentPreviewDiskCache()

  private static var activePreviews = 0
  private static var previewWaiters: [CheckedContinuation<Bool, Never>] = []

  private static func acquirePreviewSlot() async -> Bool {
    if activePreviews < 4 { activePreviews += 1; return true }
    guard previewWaiters.count < 64 else { return false }
    return await withCheckedContinuation { previewWaiters.append($0) }
  }

  private static func releasePreviewSlot() {
    if previewWaiters.isEmpty { activePreviews -= 1 } else { previewWaiters.removeFirst().resume(returning: true) }
  }

  public let namespace: String
  private let fetch: Fetch
  private let fetchPreview: Fetch
  private let fetchPrefix: FetchPrefix?
  private let version: Version
  private let backoff: AttachmentPreviewBackoff
  private var versions: [String: String] = [:]

  public init(
    namespace: String,
    fetch: @escaping Fetch,
    fetchPreview: @escaping Fetch,
    fetchPrefix: FetchPrefix? = nil,
    version: @escaping Version,
    backoff: AttachmentPreviewBackoff = .standard
  ) {
    self.namespace = namespace
    self.fetch = fetch
    self.fetchPreview = fetchPreview
    self.fetchPrefix = fetchPrefix
    self.version = version
    self.backoff = backoff
  }

  public func memoryPreview(for file: PreviewFile) -> AttachmentPreviewImage? {
    Self.memory.object(forKey: baseKey(for: file.source) as NSString)?.value
  }

  public func cachedPreview(for file: PreviewFile) async -> AttachmentPreviewImage? {
    let key = baseKey(for: file.source)
    if let cached = Self.memory.object(forKey: key as NSString)?.value {
      return cached
    }
    guard let payload = await Self.disk.load(baseKey: key, expectedVersion: nil),
      let preview = await decodeDiskPayload(payload)
    else { return nil }
    storeInMemory(preview, key: key)
    return preview
  }

  public func image(for file: PreviewFile) async -> AttachmentPreviewImage? {
    var attempt = 0
    while true {
      switch await loadOnce(file) {
      case let .loaded(preview): return preview
      case .unavailable: return nil
      case .failed:
        guard await backoff.wait(afterAttempt: attempt) else { return nil }
        attempt += 1
      }
    }
  }

  public func data(for source: PreviewFile.Source) async throws -> Data {
    try await fetch(source)
  }

  public func dataPrefix(for source: PreviewFile.Source, length: Int) async throws -> Data {
    guard let fetchPrefix else { return try await fetch(source).prefix(length) }
    return try await fetchPrefix(source, length)
  }

  private func baseKey(for source: PreviewFile.Source) -> String {
    "preview-480-v2:\(namespace):\(source.cacheKey)"
  }

  private func loadOnce(_ file: PreviewFile) async -> AttachmentPreviewOutcome {
    let key = baseKey(for: file.source)
    let resolvedVersion: String
    do {
      resolvedVersion = try await fileVersion(for: file.source)
    } catch {
      return AttachmentPreviewOutcome(failure: error)
    }
    if let stored = await storedPreview(key: key, version: resolvedVersion) { return .loaded(stored) }

    let outcome = await sharedFetch(file, key: key, version: resolvedVersion)
    if case let .loaded(preview) = outcome { remember(preview, key: key) }
    return outcome
  }

  private func storedPreview(key: String, version: String) async -> AttachmentPreviewImage? {
    if let cached = Self.memory.object(forKey: key as NSString)?.value, cached.version == version {
      return cached
    }
    guard let payload = await Self.disk.load(baseKey: key, expectedVersion: version),
      let preview = await decodeDiskPayload(payload)
    else { return nil }
    storeInMemory(preview, key: key)
    return preview
  }

  private func sharedFetch(
    _ file: PreviewFile, key: String, version: String
  ) async -> AttachmentPreviewOutcome {
    let requestKey = "\(key)\u{0}\(version)"
    if let task = Self.inFlight[requestKey] { return await task.value }

    let task = Task { await fetchOutcome(file, version: version) }
    Self.inFlight[requestKey] = task
    let outcome = await task.value
    Self.inFlight[requestKey] = nil
    return outcome
  }

  private func fetchOutcome(_ file: PreviewFile, version: String) async -> AttachmentPreviewOutcome {
    guard await Self.acquirePreviewSlot() else { return .failed }
    defer { Self.releasePreviewSlot() }
    do {
      if let format = file.modelFormat {
        let model = try await dataPrefix(for: file.source, length: FileMediaPreview.byteLimit + 1)
        guard let png = await FileModelThumbnail.render(model, format: format) else { return .unavailable }
        return await Self.decodedOutcome(png, version: version)
      }
      return await Self.decodedOutcome(try await fetchPreview(file.source), version: version)
    } catch {
      return AttachmentPreviewOutcome(failure: error)
    }
  }

  private static func decodedOutcome(_ data: Data, version: String) async -> AttachmentPreviewOutcome {
    guard data.count <= maximumPreviewBytes else { return .unavailable }
    let preview = await Task.detached(priority: .userInitiated) {
      AttachmentPreviewCodec.preview(data: data, version: version)
    }.value
    return preview.map(AttachmentPreviewOutcome.loaded) ?? .unavailable
  }

  private func remember(_ preview: AttachmentPreviewImage, key: String) {
    storeInMemory(preview, key: key)
    Task(priority: .utility) {
      let encoded = await Task.detached(priority: .utility) { AttachmentPreviewCodec.pngData(for: preview.image) }.value
      guard let encoded else { return }
      await Self.disk.store(
        baseKey: key, version: preview.version, width: preview.image.size.width,
        height: preview.image.size.height, thumbnail: encoded)
    }
  }

  private func fileVersion(for source: PreviewFile.Source) async throws -> String {
    if let cached = versions[source.cacheKey] { return cached }
    let resolved = try await version(source) ?? "unversioned"
    if versions.count >= 256 { versions.removeAll(keepingCapacity: true) }
    versions[source.cacheKey] = resolved
    return resolved
  }

  private func decodeDiskPayload(
    _ payload: AttachmentPreviewDiskCache.Payload
  ) async -> AttachmentPreviewImage? {
    let image = await Task.detached(priority: .userInitiated) {
      OSImage(data: payload.thumbnail)
    }.value
    guard let image else { return nil }
    return AttachmentPreviewImage(
      image: image,
      aspectRatio: payload.width / payload.height,
      version: payload.version
    )
  }

  private func storeInMemory(_ preview: AttachmentPreviewImage, key: String) {
    #if canImport(AppKit)
      let cost = preview.image.representations.reduce(0) { result, representation in
        result + max(1, representation.pixelsWide * representation.pixelsHigh * 4)
      }
    #elseif canImport(UIKit)
      let cost =
        preview.image.cgImage.map { $0.bytesPerRow * $0.height }
        ?? Int(preview.image.size.width * preview.image.size.height * 4)
    #endif
    Self.memory.setObject(
      AttachmentPreviewBox(preview),
      forKey: key as NSString,
      cost: max(1, cost)
    )
  }
}

extension EnvironmentValues {
  @Entry public var attachmentImages: AttachmentImageStore? = nil
}

public nonisolated func attachmentPreviewImage(
  fileURL: URL,
  isVideo: Bool,
  isPDF: Bool
) async -> OSImage? {
  let maxPixelSize: CGFloat = 480
  if isVideo {
    let generator = AVAssetImageGenerator(asset: AVURLAsset(url: fileURL))
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: maxPixelSize, height: maxPixelSize)
    let time = CMTime(seconds: 0.1, preferredTimescale: 600)
    var frame = try? await generator.image(at: time)
    if frame == nil {
      frame = try? await generator.image(at: .zero)
    }
    guard let frame else { return nil }
    return AttachmentPreviewCodec.osImage(frame.image)
  }
  #if canImport(AppKit)
    if isPDF || UTType(filenameExtension: fileURL.pathExtension) == .svg {
      return NSImage(contentsOf: fileURL)
    }
  #else
    if isPDF {
      guard let page = PDFDocument(url: fileURL)?.page(at: 0) else { return nil }
      return page.thumbnail(of: CGSize(width: maxPixelSize, height: maxPixelSize), for: .cropBox)
    }
  #endif
  guard
    let source = CGImageSourceCreateWithURL(
      fileURL as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
    let image = CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
      ] as CFDictionary)
  else { return nil }
  return AttachmentPreviewCodec.osImage(image)
}
