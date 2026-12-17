import CoreGraphics
import ScreenSharing
import Testing

@testable import ScreenSharingPane

@Suite("Touch and keyboard input")
struct ScreenSharingTouchInputTests {
  let point = ScreenSharingPointer(x: 0.5, y: 0.5)
  let size = CGSize(width: 400, height: 200)

  private func clickCounts(_ events: [ScreenSharingInputEvent]) -> [UInt8] {
    events.compactMap {
      guard case .button(_, _, true, let clicks, _) = $0 else { return nil }
      return clicks
    }
  }

  @Test("Quick taps count at the cursor until it moves or the taps slow down")
  func multiClick() {
    var input = ScreenSharingPointerInput()
    let counts = [10.0, 10.3, 10.6, 10.9, 11.3].flatMap { clickCounts(input.tap(time: $0)) }
    #expect(counts == [1, 2, 3, 1, 1])
    _ = input.move(by: CGPoint(x: 100, y: 0), in: size)
    #expect(clickCounts(input.tap(time: 11.4)) == [1])
  }

  @Test("Swipes accumulate without pressing a button and taps click at the resulting cursor")
  func clickSequence() {
    var input = ScreenSharingPointerInput()
    let first = ScreenSharingPointer(x: 0.75, y: 0.5)
    let end = ScreenSharingPointer(x: 0.75, y: 0.25)
    #expect(input.move(by: CGPoint(x: 100, y: 0), in: size) == [.move(first, modifiers: 0)])
    #expect(input.move(by: CGPoint(x: 0, y: -50), in: size) == [.move(end, modifiers: 0)])
    #expect(
      input.tap(time: 0) == [
        .move(end, modifiers: 0),
        .button(end, button: 0, down: true, clicks: 1, modifiers: 0),
        .button(end, button: 0, down: false, clicks: 1, modifiers: 0),
      ])
    #expect(
      input.secondaryClick() == [
        .move(end, modifiers: 0),
        .button(end, button: 1, down: true, clicks: 1, modifiers: 0),
        .button(end, button: 1, down: false, clicks: 1, modifiers: 0),
      ])
  }

  @Test("The cursor stops at the edges and reverses immediately even when zoomed")
  func edges() {
    var input = ScreenSharingPointerInput()
    let swipe = CGPoint(x: -400, y: 200)
    _ = input.move(by: swipe, in: size)
    #expect(input.position == ScreenSharingPointer(x: 0, y: 1))
    #expect(input.move(by: swipe, in: size).isEmpty)
    _ = input.move(by: CGPoint(x: 100, y: -50), in: CGSize(width: 800, height: 400))
    #expect(input.position == ScreenSharingPointer(x: 0.125, y: 0.875))
  }

  @Test("Both host coordinate formats place the arrow and leaving the display keeps its last position")
  func hostCursor() {
    var input = ScreenSharingPointerInput()
    input.follow(.position(RFBPoint(x: 100, y: 150)), videoSize: size)
    #expect(input.position == ScreenSharingPointer(x: 0.25, y: 0.75))
    input.follow(.normalizedPosition(point), videoSize: nil)
    input.follow(.normalizedPosition(nil), videoSize: nil)
    #expect(input.position == point)
  }

  @Test("Touch and hold drags from the cursor and releases once at the final position")
  func drag() {
    var input = ScreenSharingPointerInput()
    let end = ScreenSharingPointer(x: 0.75, y: 0.75)
    #expect(input.dragBegan().last == .button(point, button: 0, down: true, clicks: 1, modifiers: 0))
    #expect(input.move(by: CGPoint(x: 100, y: 50), in: size) == [.move(end, modifiers: 0)])
    #expect(input.dragEnded() == [.button(end, button: 0, down: false, clicks: 1, modifiers: 0)])
    #expect(input.dragEnded().isEmpty)
  }

  @Test("A new scroll gesture starts without the fraction of a pixel the last one left")
  func scrollGestureStartsFresh() {
    var input = ScreenSharingPointerInput()
    #expect(input.scrolled(dx: 0, dy: 0.9).isEmpty)
    input.scrollBegan()
    #expect(input.scrolled(dx: 0, dy: 0.2).isEmpty)
  }

  @Test("Fractional scroll deltas accumulate instead of being dropped")
  func scroll() {
    var input = ScreenSharingPointerInput()
    #expect(input.scrolled(dx: 0, dy: -0.6).isEmpty)
    #expect(input.scrolled(dx: 0, dy: -0.6) == [.scroll(point, x: 0, y: -1, modifiers: 0)])
  }

  @Test("Typing ASCII presses Mac keys, with Shift for capitals and symbols")
  func typing() {
    #expect(
      ScreenSharingKeyboard.type("a!", modifiers: []) == [
        .key(code: 0, down: true, repeatKey: false, modifiers: 0),
        .key(code: 0, down: false, repeatKey: false, modifiers: 0),
        .key(code: 56, down: true, repeatKey: false, modifiers: 1),
        .key(code: 18, down: true, repeatKey: false, modifiers: 1),
        .key(code: 18, down: false, repeatKey: false, modifiers: 1),
        .key(code: 56, down: false, repeatKey: false, modifiers: 0),
      ])
    #expect(ScreenSharingKeyboard.key(for: "Q")?.code == 12)
    #expect(ScreenSharingKeyboard.key(for: "Q")?.shifted == true)
    #expect(ScreenSharingKeyboard.key(for: "\n")?.code == ScreenSharingKey.returnKey.rawValue)
  }

  @Test("Characters without a Mac key are sent as text; with a held modifier they are dropped")
  func unmappedText() {
    #expect(
      ScreenSharingKeyboard.type("é😀x", modifiers: []) == [
        .text("é😀"),
        .key(code: 7, down: true, repeatKey: false, modifiers: 0),
        .key(code: 7, down: false, repeatKey: false, modifiers: 0),
      ])
    #expect(ScreenSharingKeyboard.type("é", modifiers: .command).isEmpty)
  }

  @Test("A shortcut holds its modifiers around the key and releases them in reverse")
  func shortcut() {
    let events = ScreenSharingKeyboard.press(code: 8, modifiers: [.command, .shift])
    #expect(
      events == [
        .key(code: 55, down: true, repeatKey: false, modifiers: 8),
        .key(code: 56, down: true, repeatKey: false, modifiers: 9),
        .key(code: 8, down: true, repeatKey: false, modifiers: 9),
        .key(code: 8, down: false, repeatKey: false, modifiers: 9),
        .key(code: 56, down: false, repeatKey: false, modifiers: 8),
        .key(code: 55, down: false, repeatKey: false, modifiers: 0),
      ])
    #expect(events.allSatisfy { $0.isValid })
  }

  @Test("Hardware keyboard usages map to the same Mac keys as typed characters")
  func hardwareKeys() {
    #expect(ScreenSharingKeyboard.code(forHIDUsage: 4) == ScreenSharingKeyboard.key(for: "a")?.code)
    #expect(ScreenSharingKeyboard.code(forHIDUsage: 29) == ScreenSharingKeyboard.key(for: "z")?.code)
    #expect(ScreenSharingKeyboard.code(forHIDUsage: 39) == ScreenSharingKeyboard.key(for: "0")?.code)
    #expect(ScreenSharingKeyboard.code(forHIDUsage: 42) == ScreenSharingKey.delete.rawValue)
    #expect(ScreenSharingKeyboard.code(forHIDUsage: 80) == ScreenSharingKey.left.rawValue)
    #expect(ScreenSharingKeyboard.code(forHIDUsage: 225) == nil)
  }
}

@Suite("Following the cursor in a zoomed view")
struct ScreenSharingEdgeScrollTests {
  @Test("The view follows the arrow at either edge and leaves the letterboxed axis centered")
  func edges() {
    let viewport = CGRect(x: 200, y: -100, width: 400, height: 800)
    func offset(_ x: CGFloat) -> CGPoint {
      ScreenSharingEdgeScroll.offset(
        for: CGPoint(x: x, y: 0), in: viewport, contentSize: CGSize(width: 800, height: 600))
    }
    #expect(offset(400) == viewport.origin)
    #expect(offset(200) == CGPoint(x: 168, y: -100))
    #expect(offset(600) == CGPoint(x: 232, y: -100))
    #expect(offset(0) == CGPoint(x: 0, y: -100))
    #expect(offset(800) == CGPoint(x: 400, y: -100))
  }
}
