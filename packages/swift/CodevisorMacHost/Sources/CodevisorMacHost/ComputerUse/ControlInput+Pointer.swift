import AppKit

extension ControlInput {
  private func point(_ x: Double?, _ y: Double?) throws -> CGPoint {
    guard let x, let y, x >= 0, y >= 0, x < width, y < height else {
      throw MacHostFailure(
        "Coordinates must be inside this snapshot's screenshot, in pixels. Capture a screenshot first.")
    }
    return CGPoint(x: bounds.x + x * bounds.width / width, y: bounds.y + y * bounds.height / height)
  }

  private func indicate(_ ticket: UInt64, _ point: CGPoint) {
    captureReply(
      ticket, "pointer", ["x": (point.x - bounds.x) / bounds.width, "y": (point.y - bounds.y) / bounds.height])
  }

  func pointer(_ ticket: UInt64) throws {
    switch tool {
    case "click":
      let position = try point(args.x, args.y)
      let count = args.clickCount ?? 1
      guard (1...2).contains(count) else { throw MacHostFailure("click_count must be 1 or 2") }
      let button: CGMouseButton
      switch args.button ?? args.mouseButton ?? "left" {
      case "left": button = .left
      case "right": button = .right
      case "middle", "center": button = .center
      default: throw MacHostFailure("Choose left, right or middle.")
      }
      let flags = try args.key.map(computerUseModifierFlags) ?? []
      indicate(ticket, position)
      for index in 1...count { try click(position, button: button, count: index, flags: flags) }
    case "drag":
      let start = try point(args.fromX, args.fromY)
      let end = try point(args.toX, args.toY)
      try drag(start, end, ticket)
    case "scroll":
      let location =
        args.x == nil && args.y == nil
        ? CGPoint(x: bounds.rect.midX, y: bounds.rect.midY) : try point(args.x, args.y)
      try scroll(location)
      indicate(ticket, location)
    default: throw MacHostFailure("Unsupported pointer command.")
    }
  }

  private func mouse(_ type: CGEventType, _ at: CGPoint, _ button: CGMouseButton = .left) throws -> CGEvent {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: button)
    else { throw MacHostFailure("Unable to create mouse event.") }
    event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window))
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window))
    return event
  }

  private func click(_ at: CGPoint, button: CGMouseButton, count: Int, flags: CGEventFlags) throws {
    let press: CGEventType = button == .left ? .leftMouseDown : button == .right ? .rightMouseDown : .otherMouseDown
    let release: CGEventType = button == .left ? .leftMouseUp : button == .right ? .rightMouseUp : .otherMouseUp
    let down = try mouse(press, at, button)
    let up = try mouse(release, at, button)
    try check()
    for event in [down, up] {
      event.flags = flags
      event.setIntegerValueField(.mouseEventClickState, value: Int64(count))
      event.postToPid(pid)
      Thread.sleep(forTimeInterval: 0.012)
    }
  }

  private func drag(_ start: CGPoint, _ end: CGPoint, _ ticket: UInt64) throws {
    let down = try mouse(.leftMouseDown, start)
    let up = try mouse(.leftMouseUp, start)
    try check()
    indicate(ticket, start)
    down.postToPid(pid)
    defer { up.postToPid(pid) }
    for step in 1...16 {
      try check()
      let fraction = CGFloat(step) / 16
      let p = CGPoint(x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction)
      let event = try mouse(.leftMouseDragged, p)
      event.postToPid(pid)
      indicate(ticket, p)
      up.location = p
      Thread.sleep(forTimeInterval: 0.012)
    }
  }

  private func scroll(_ point: CGPoint) throws {
    let pages = args.pages ?? 1
    guard pages > 0, pages <= 100 else { throw MacHostFailure("Choose a positive number of pages up to 100.") }
    let vertical = Int32(bounds.height * pages)
    let horizontal = Int32(bounds.width * pages)
    let delta: (Int32, Int32)
    switch args.direction ?? "down" {
    case "u", "up": delta = (vertical, 0)
    case "d", "down": delta = (-vertical, 0)
    case "l", "left": delta = (0, horizontal)
    case "r", "right": delta = (0, -horizontal)
    default: throw MacHostFailure("Choose a scroll direction.")
    }
    guard
      let event = CGEvent(
        scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
        wheel1: delta.0, wheel2: delta.1, wheel3: 0)
    else { throw MacHostFailure("Unable to create scroll event.") }
    event.location = point
    try check()
    event.postToPid(pid)
  }
}
