import CoreGraphics
import SwiftUI
import Testing

@testable import CodevisorUI

@MainActor
@Suite("Tab pager")
struct TabPagerTests {
  enum Tab: CaseIterable { case info, harness, machine, media }

  func settledPager() -> TabPager<Tab> {
    let pager = TabPager(tabs: Tab.allCases, selection: .info)
    pager.settle()
    return pager
  }

  func swipe(_ pager: TabPager<Tab>, through held: [CGFloat], landing: [CGFloat]) {
    pager.enter(.interacting)
    held.forEach(pager.moved(to:))
    pager.enter(.decelerating)
    landing.forEach(pager.moved(to:))
    pager.enter(.idle)
  }

  @Test("At rest only the open page works, and the pages beside it are ready to be swiped in")
  func pagesBesideAreReady() {
    let pager = settledPager()

    #expect(pager.visible == [.info])
    #expect(pager.loaded == [.info, .harness])
  }

  @Test("A swipe selects the tab it lands on, not the one under the finger")
  func swipeSelectsWhereItLands() {
    let pager = settledPager()

    pager.enter(.interacting)
    pager.moved(to: 0.7)
    #expect(pager.selection == .info)
    #expect(pager.visible == [.info, .harness])

    pager.enter(.decelerating)
    pager.moved(to: 0.8)
    #expect(pager.selection == .harness)

    pager.moved(to: 1)
    pager.enter(.idle)
    #expect(pager.selection == .harness)
    #expect(pager.visible == [.harness])
    #expect(pager.loaded == [.info, .harness, .machine])
  }

  @Test("A swipe turned around keeps its tab")
  func swipeCanTurnAround() {
    let pager = settledPager()

    swipe(pager, through: [0.3, 0.7, 0.4], landing: [0.2, 0])

    #expect(pager.selection == .info)
    #expect(pager.visible == [.info])
  }

  @Test("Pulling past the first page selects nothing else")
  func endsHold() {
    let pager = settledPager()

    swipe(pager, through: [-0.1, -0.2], landing: [-0.1, 0])

    #expect(pager.selection == .info)
  }

  @Test("Tapping the next tab scrolls there")
  func neighborScrolls() {
    let pager = settledPager()

    pager.select(.harness)

    #expect(pager.selection == .harness)
    #expect(pager.jump == nil)
    #expect(pager.request == PageRequest(tab: .harness, isAnimated: true, number: 1))
  }

  @Test("Tapping a far tab first moves unseen beside it, then slides one page, waking only those two pages")
  func farTabIsOnePageAway() {
    let pager = settledPager()

    pager.select(.media)
    #expect(pager.selection == .media)
    #expect(pager.request == PageRequest(tab: .machine, isAnimated: false, number: 1))

    pager.moved(to: 2)
    #expect(pager.request == PageRequest(tab: .media, isAnimated: true, number: 2))
    #expect(pager.jump == PageJump(start: 0, end: 3, fades: false))
    #expect(pager.visible == [.info, .media])
    #expect(pager.selection == .media)

    pager.enter(.animating)
    pager.moved(to: 3)
    pager.enter(.idle)
    #expect(pager.jump == nil)
    #expect(pager.selection == .media)
    #expect(pager.visible == [.media])
  }

  @Test("A slide that was cut short still ends on the tapped tab")
  func interruptedSlideEndsOnItsTab() {
    let pager = settledPager()

    pager.select(.media)
    pager.moved(to: 2)
    pager.enter(.animating)
    pager.moved(to: 2.2)
    pager.enter(.idle)

    #expect(pager.request == PageRequest(tab: .media, isAnimated: false, number: 3))
    #expect(pager.selection == .media)
    #expect(pager.jump == nil)
  }

  @Test("A page that was open once stays loaded, so it keeps its scroll position")
  func pagesStayLoaded() {
    let pager = settledPager()

    swipe(pager, through: [0.5], landing: [1])
    swipe(pager, through: [1.5], landing: [2])
    swipe(pager, through: [2.5], landing: [3])

    #expect(pager.loaded == Set(Tab.allCases))
  }

  @Test("Tapping back before the tap has landed returns to the first tab")
  func tapCanBeTakenBack() {
    let pager = settledPager()

    pager.select(.media)
    pager.moved(to: 2)
    pager.enter(.animating)
    pager.moved(to: 2.2)
    pager.select(.info)
    #expect(pager.jump == nil)
    #expect(pager.request == PageRequest(tab: .info, isAnimated: false, number: 3))

    pager.moved(to: 0)
    pager.enter(.idle)
    #expect(pager.selection == .info)
  }

  @Test("With Reduce Motion a tap moves unseen to its page and fades it in")
  func reducedMotionFades() {
    let pager = settledPager()
    pager.reducesMotion = true

    pager.select(.harness)
    #expect(pager.jump == PageJump(start: 0, end: 1, fades: true))
    #expect(pager.request == PageRequest(tab: .harness, isAnimated: false, number: 1))
    #expect(pager.visible == [.info, .harness])

    pager.moved(to: 1)
    #expect(pager.selection == .harness)
    #expect(pager.visible == [.harness])
  }
}
