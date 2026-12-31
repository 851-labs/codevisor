import SwiftUI

enum FeedImage {
  static func image(_ image: OSImage) -> Image {
    #if canImport(AppKit)
      Image(nsImage: image)
    #else
      Image(uiImage: image)
    #endif
  }
}
