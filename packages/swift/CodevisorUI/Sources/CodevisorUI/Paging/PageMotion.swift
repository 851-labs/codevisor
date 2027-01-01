import CoreGraphics

struct PageMotion: Equatable, Sendable {
  let jump: PageJump?
  let fade: CGFloat

  init(jump: PageJump? = nil, fade: CGFloat = 0) {
    self.jump = jump
    self.fade = fade
  }

  func shift(of page: Int, at progress: CGFloat) -> CGFloat {
    guard let jump, page == jump.start else { return 0 }

    let position = jump.fades ? 0 : -jump.fraction(at: progress) * CGFloat(jump.direction)
    return position - (CGFloat(page) - progress)
  }

  func opacity(of page: Int) -> Double {
    guard let jump else { return 1 }

    switch page {
    case jump.start: return jump.fades ? 1 - fade : 1
    case jump.end: return jump.fades ? fade : 1
    default: return 0
    }
  }

  func isVisible(_ page: Int, at progress: CGFloat) -> Bool {
    guard let jump else { return abs(CGFloat(page) - progress) < 0.999 }
    return page == jump.start || page == jump.end
  }

  func pills(at progress: CGFloat, over frames: [CGRect]) -> [PagePill] {
    guard let first = frames.first else { return [] }
    guard frames.count > 1 else { return [PagePill(frame: first, opacity: 1)] }

    guard let jump else {
      let start = min(max(Int(progress.rounded(.down)), 0), frames.count - 2)
      return [.between(frames[start], frames[start + 1], fraction: progress - CGFloat(start))]
    }
    guard jump.fades else {
      return [.between(frames[jump.start], frames[jump.end], fraction: jump.fraction(at: progress))]
    }
    return [PagePill(frame: frames[jump.start], opacity: 1 - fade), PagePill(frame: frames[jump.end], opacity: fade)]
  }
}
