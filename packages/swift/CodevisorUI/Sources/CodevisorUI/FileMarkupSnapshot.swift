import CoreGraphics
import Foundation

struct FileMarkupSnapshot: Sendable {
  static let maximumSide: CGFloat = 4_000

  let image: CGImage
  var context = ""

  static func decode(_ data: Data) async -> Self? {
    guard let image = await ImageMarkupRenderer.decode(data) else { return nil }
    return Self(image: image)
  }
}
