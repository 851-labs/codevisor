import CoreGraphics

struct PageJump: Equatable, Sendable {
  let start: Int
  let end: Int
  let fades: Bool

  var direction: Int { end > start ? 1 : -1 }

  var slot: Int { fades ? end : end - direction }

  func fraction(at progress: CGFloat) -> CGFloat {
    min(max((progress - CGFloat(slot)) * CGFloat(direction), 0), 1)
  }
}
