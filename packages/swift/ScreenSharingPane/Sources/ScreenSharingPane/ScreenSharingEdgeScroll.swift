import CoreGraphics

enum ScreenSharingEdgeScroll {
  static let margin: CGFloat = 32

  static func offset(for cursor: CGPoint, in viewport: CGRect, contentSize: CGSize) -> CGPoint {
    func origin(_ point: CGFloat, _ current: CGFloat, _ length: CGFloat, _ content: CGFloat) -> CGFloat {
      guard content > length else { return current }
      let inset = min(margin, length / 2)
      let visible = min(point - inset, max(current, point + inset - length))
      return min(content - length, max(0, visible))
    }
    return CGPoint(
      x: origin(cursor.x, viewport.minX, viewport.width, contentSize.width),
      y: origin(cursor.y, viewport.minY, viewport.height, contentSize.height))
  }
}
