import CoreGraphics
import Foundation
import ScreenSharing

struct ScreenSharingPointerInput {
  static let multiClickInterval: TimeInterval = 0.35

  private(set) var position = ScreenSharingPointer(x: 0.5, y: 0.5)
  private var lastClick: (time: TimeInterval, count: UInt8)?
  private var scroll = ScreenSharingScrollAccumulator()
  private var dragging = false

  mutating func follow(_ update: ScreenSharingCursorUpdate, videoSize: CGSize?) {
    switch update {
    case .normalizedPosition(let point?):
      if point.isValid { position = point }
    case .position(let point):
      guard let videoSize, videoSize.width > 0, videoSize.height > 0 else { return }
      position = ScreenSharingPointer(
        x: min(1, max(0, CGFloat(point.x) / videoSize.width)),
        y: min(1, max(0, CGFloat(point.y) / videoSize.height)))
    default:
      return
    }
  }

  mutating func move(by delta: CGPoint, in size: CGSize) -> [ScreenSharingInputEvent] {
    guard size.width > 0, size.height > 0 else { return [] }
    let next = ScreenSharingPointer(
      x: min(1, max(0, position.x + delta.x / size.width)),
      y: min(1, max(0, position.y + delta.y / size.height)))
    guard next != position else { return [] }

    lastClick = nil
    position = next
    return [.move(position, modifiers: 0)]
  }

  mutating func tap(time: TimeInterval) -> [ScreenSharingInputEvent] {
    let count: UInt8
    if let lastClick, time - lastClick.time <= Self.multiClickInterval {
      count = lastClick.count % 3 + 1
    } else {
      count = 1
    }
    lastClick = (time, count)
    return click(button: 0, count: count)
  }

  mutating func secondaryClick() -> [ScreenSharingInputEvent] {
    lastClick = nil
    return click(button: 1, count: 1)
  }

  mutating func dragBegan() -> [ScreenSharingInputEvent] {
    lastClick = nil
    dragging = true
    return [.move(position, modifiers: 0), .button(position, button: 0, down: true, clicks: 1, modifiers: 0)]
  }

  mutating func dragEnded() -> [ScreenSharingInputEvent] {
    guard dragging else { return [] }
    dragging = false
    return [.button(position, button: 0, down: false, clicks: 1, modifiers: 0)]
  }

  mutating func scrollBegan() {
    lastClick = nil
    scroll = ScreenSharingScrollAccumulator()
  }

  mutating func scrolled(dx: Double, dy: Double) -> [ScreenSharingInputEvent] {
    let delta = scroll.add(x: dx, y: dy)
    guard delta.x != 0 || delta.y != 0 else { return [] }
    return [.scroll(position, x: delta.x, y: delta.y, modifiers: 0)]
  }

  private func click(button: UInt8, count: UInt8) -> [ScreenSharingInputEvent] {
    [
      .move(position, modifiers: 0),
      .button(position, button: button, down: true, clicks: count, modifiers: 0),
      .button(position, button: button, down: false, clicks: count, modifiers: 0),
    ]
  }
}
