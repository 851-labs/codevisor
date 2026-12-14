import AppKit

final class VoiceCallPillHandleView: NSView {
  private static let slop: CGFloat = 3

  var onClick: () -> Void = {}
  var onMove: () -> Void = {}

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
    true
  }

  override func mouseDown(with event: NSEvent) {
    guard let window else { return }

    let grabbed = Self.screenPoint(of: event)
    let origin = window.frame.origin
    var isDragging = false
    while let next = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
      let pointer = Self.screenPoint(of: next)
      let offset = CGSize(width: pointer.x - grabbed.x, height: pointer.y - grabbed.y)
      isDragging = isDragging || abs(offset.width) > Self.slop || abs(offset.height) > Self.slop
      if isDragging { window.setFrameOrigin(CGPoint(x: origin.x + offset.width, y: origin.y + offset.height)) }
      if next.type == .leftMouseUp { break }
    }
    if isDragging {
      onMove()
    } else {
      onClick()
    }
  }

  private static func screenPoint(of event: NSEvent) -> CGPoint {
    guard let location = event.cgEvent?.location, let primary = NSScreen.screens.first else {
      return NSEvent.mouseLocation
    }
    return CGPoint(x: location.x, y: primary.frame.maxY - location.y)
  }
}
