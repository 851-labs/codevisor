import Foundation
import ImageIO
import UniformTypeIdentifiers

enum ImageMarkupRenderer {
  private static let maximumPixels: CGFloat = 16_000_000

  @concurrent
  static func decode(_ data: Data) async -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? CGFloat,
      let height = properties[kCGImagePropertyPixelHeight] as? CGFloat,
      width > 0, height > 0
    else { return nil }

    let scale = min(1, sqrt(maximumPixels / (width * height)))
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: max(width, height) * scale,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }

  @concurrent
  static func png(image: CGImage, strokes: [ImageMarkupStroke], canvas: CGSize?) async -> Data? {
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(
        data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }

    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    context.translateBy(x: 0, y: CGFloat(image.height))
    context.scaleBy(x: 1, y: -1)
    if let canvas {
      context.scaleBy(x: CGFloat(image.width) / canvas.width, y: CGFloat(image.height) / canvas.height)
    }
    for stroke in strokes { stroke.draw(in: context) }

    let data = NSMutableData()
    guard let output = context.makeImage(),
      let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(destination, output, nil)
    return CGImageDestinationFinalize(destination) ? data as Data : nil
  }
}
