import CoreGraphics
import Foundation
import ImageIO

struct FeedDecodedImage: @unchecked Sendable {
  let image: OSImage
  let bytes: Int
}

enum FeedImageDecoder {
  private static let maxPixelSize = 1_600

  @concurrent
  nonisolated static func decode(_ data: Data) async -> FeedDecodedImage? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
    ]
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { return nil }

    return FeedDecodedImage(image: AttachmentPreviewCodec.osImage(image), bytes: image.bytesPerRow * image.height)
  }
}
