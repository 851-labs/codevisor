import CoreGraphics

struct PagePill: Equatable, Sendable {
  let frame: CGRect
  let opacity: Double

  static func between(_ start: CGRect, _ end: CGRect, fraction: CGFloat) -> PagePill {
    func mix(_ start: CGFloat, _ end: CGFloat) -> CGFloat { start + (end - start) * fraction }
    let frame = CGRect(
      x: mix(start.minX, end.minX), y: mix(start.minY, end.minY),
      width: max(0, mix(start.width, end.width)), height: max(0, mix(start.height, end.height)))
    return PagePill(frame: frame, opacity: 1)
  }
}
