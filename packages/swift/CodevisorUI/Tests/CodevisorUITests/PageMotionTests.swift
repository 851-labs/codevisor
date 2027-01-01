import CoreGraphics
import Testing

@testable import CodevisorUI

@Suite("Page motion")
struct PageMotionTests {
  let tabs = [
    CGRect(x: 0, y: 5, width: 40, height: 34),
    CGRect(x: 50, y: 5, width: 80, height: 34),
    CGRect(x: 140, y: 5, width: 60, height: 34),
    CGRect(x: 210, y: 5, width: 50, height: 34),
  ]

  func pill(_ motion: PageMotion, at progress: CGFloat) throws -> CGRect {
    let pills = motion.pills(at: progress, over: tabs)
    try #require(pills.count == 1)
    #expect(pills[0].opacity == 1)
    return pills[0].frame
  }

  @Test("The pill lies on the tab of a page at rest and stretches between two tabs with the page")
  func pillFollowsThePage() throws {
    let motion = PageMotion()

    #expect(try pill(motion, at: 1) == tabs[1])
    #expect(try pill(motion, at: 0.5) == CGRect(x: 25, y: 5, width: 60, height: 34))
    #expect(try pill(motion, at: 3) == tabs[3])
  }

  @Test("Past either end the pill gives way with the page")
  func pillGivesWayAtTheEnds() throws {
    let motion = PageMotion()

    #expect(try pill(motion, at: -0.1).minX == -5)
    #expect(try pill(motion, at: 3.1).minX == 217)
  }

  @Test("Pages lie side by side and move only with the scroll")
  func pagesLieSideBySide() {
    let motion = PageMotion()

    for page in 0...3 {
      #expect(motion.shift(of: page, at: 1.25) == 0)
      #expect(motion.opacity(of: page) == 1)
    }
    #expect((0...3).filter { motion.isVisible($0, at: 1.25) } == [1, 2])
    #expect((0...3).filter { motion.isVisible($0, at: 2) } == [2])
  }

  @Test(
    "A jump slides the far page in beside the one it leaves, and only the page it leaves is out of place",
    arguments: [(0, 3), (3, 0)])
  func jumpSkipsThePagesBetween(start: Int, end: Int) throws {
    let jump = PageJump(start: start, end: end, fades: false)
    let motion = PageMotion(jump: jump)
    let direction = CGFloat(jump.direction)
    let halfway = CGFloat(jump.slot) + 0.5 * direction
    func onScreen(_ page: Int, at progress: CGFloat) -> CGFloat {
      CGFloat(page) - progress + motion.shift(of: page, at: progress)
    }

    #expect(onScreen(start, at: CGFloat(start)) == 0)
    #expect(onScreen(start, at: CGFloat(jump.slot)) == 0)
    #expect(onScreen(end, at: CGFloat(jump.slot)) == direction)
    #expect(onScreen(start, at: halfway) == -0.5 * direction)
    #expect(onScreen(end, at: halfway) == 0.5 * direction)
    #expect(motion.shift(of: end, at: halfway) == 0)
    #expect((0...3).filter { motion.opacity(of: $0) == 0 } == [1, 2])
    #expect((0...3).filter { motion.isVisible($0, at: halfway) } == [0, 3])
    #expect(try pill(motion, at: CGFloat(start)) == tabs[start])
    #expect(try pill(motion, at: halfway) == CGRect(x: 105, y: 5, width: 45, height: 34))
    #expect(try pill(motion, at: CGFloat(end)) == tabs[end])
  }

  @Test("A fade holds the page it leaves in place and shows the other page and pill through it")
  func fadeStaysInPlace() {
    let motion = PageMotion(jump: PageJump(start: 0, end: 3, fades: true), fade: 0.25)

    #expect(motion.shift(of: 0, at: 3) == 3)
    #expect(motion.shift(of: 3, at: 3) == 0)
    #expect((0...3).map(motion.opacity(of:)) == [0.75, 0, 0, 0.25])
    #expect(
      motion.pills(at: 3, over: tabs) == [
        PagePill(frame: tabs[0], opacity: 0.75), PagePill(frame: tabs[3], opacity: 0.25),
      ])
  }
}
