import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

nonisolated enum BotMascotCompactImage {
  private struct Attempt {
    let pixels: Int
    let quality: Double
  }

  private static let attempts = [
    Attempt(pixels: 120, quality: 0.5), Attempt(pixels: 96, quality: 0.5), Attempt(pixels: 96, quality: 0.35),
    Attempt(pixels: 80, quality: 0.35),
  ]

  @concurrent
  static func data(of image: CGImage, byteLimit: Int) async -> Data? {
    let figure = trimmed(image)
    for attempt in attempts {
      guard let small = scaled(figure, toSide: attempt.pixels), let data = heic(small, quality: attempt.quality) else {
        return nil
      }
      if data.count <= byteLimit { return data }
    }
    return nil
  }

  private static func trimmed(_ image: CGImage) -> CGImage {
    guard let box = opaqueBox(of: image) else { return image }
    return image.cropping(to: box) ?? image
  }

  private static func opaqueBox(of image: CGImage) -> CGRect? {
    guard let context = canvas(width: image.width, height: image.height) else { return nil }

    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    guard let pixels = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }

    var box = CGRect.null
    for row in 0..<image.height {
      for column in 0..<image.width where pixels[row * context.bytesPerRow + column * 4 + 3] > 0 {
        box = box.union(CGRect(x: column, y: row, width: 1, height: 1))
      }
    }
    return box.isNull ? nil : box
  }

  private static func scaled(_ image: CGImage, toSide side: Int) -> CGImage? {
    let context = canvas(width: side, height: side)
    let scale = CGFloat(side) / CGFloat(max(image.width, image.height))
    let size = CGSize(width: CGFloat(image.width) * scale, height: CGFloat(image.height) * scale)
    let origin = CGPoint(x: (CGFloat(side) - size.width) / 2, y: (CGFloat(side) - size.height) / 2)
    context?.interpolationQuality = .high
    context?.draw(image, in: CGRect(origin: origin, size: size))
    return context?.makeImage()
  }

  private static func canvas(width: Int, height: Int) -> CGContext? {
    CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  }

  private static func heic(_ image: CGImage, quality: Double) -> Data? {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, UTType.heic.identifier as CFString, 1, nil) else {
      return nil
    }

    let options = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
    CGImageDestinationAddImage(destination, image, options)
    return CGImageDestinationFinalize(destination) ? data as Data : nil
  }
}
