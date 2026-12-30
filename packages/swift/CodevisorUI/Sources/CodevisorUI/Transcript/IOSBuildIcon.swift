import ImageIO
import SwiftUI

struct IOSBuildIcon: View {
  let png: String?
  @State private var image: CGImage?
  private let side = TranscriptInlineCardMetrics.iconSize

  var body: some View {
    Group {
      if let image {
        Image(decorative: image, scale: 1)
          .resizable()
          .interpolation(.high)
      } else {
        Image(systemName: "app.dashed")
          .font(.title3.weight(.medium))
          .foregroundStyle(.tint)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(.tint.opacity(0.12))
      }
    }
    .frame(width: side, height: side)
    .clipShape(AppIconTile.shape(side: side))
    .accessibilityHidden(true)
    .task(id: png) {
      let decoded = await Self.decode(png)
      if !Task.isCancelled { image = decoded }
    }
  }

  @concurrent
  private static func decode(_ png: String?) async -> CGImage? {
    guard let png, let data = Data(base64Encoded: png),
      let source = CGImageSourceCreateWithData(data as CFData, nil)
    else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: 120,
        kCGImageSourceShouldCacheImmediately: true,
      ] as CFDictionary)
  }
}
