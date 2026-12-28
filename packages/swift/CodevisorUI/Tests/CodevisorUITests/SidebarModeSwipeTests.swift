import Foundation
import Testing
@testable import CodevisorUI

struct SidebarModeSwipeTests {
  @Test func pickerTracksTheVisibleFractionOfCodeDuringReversalAndBounce() {
    let regular = SidebarPaging(width: 400, rightToLeft: false)
    let mirrored = SidebarPaging(width: 400, rightToLeft: true)
    let offsets: [CGFloat] = [-10, 100, 300, 200, 0, 410]

    #expect(offsets.map(regular.codeFraction) == [0, 0.25, 0.75, 0.5, 0, 1])
    #expect(offsets.map(mirrored.codeFraction) == [1, 0.75, 0.25, 0.5, 1, 0])
  }

  @Test func pagesFollowThePickerInBothLayoutDirections() {
    let regular = SidebarPaging(width: 390, rightToLeft: false)
    let mirrored = SidebarPaging(width: 390, rightToLeft: true)

    #expect(regular.offset(for: .bots) == 0)
    #expect(regular.offset(for: .code) == 390)
    #expect(mirrored.offset(for: .bots) == 390)
    #expect(mirrored.offset(for: .code) == 0)
    #expect(mirrored.settledMode(at: 390) == .bots)
    #expect(mirrored.settledMode(at: 0) == .code)
  }

  @Test func onlySettledPagesCommitEvenAfterReversingOrBouncing() {
    let pages = SidebarPaging(width: 320, rightToLeft: false)

    #expect(pages.settledMode(at: 320) == .code)
    #expect(pages.settledMode(at: 45) == nil)
    #expect(pages.settledMode(at: 300) == nil)
    #expect(pages.settledMode(at: 325) == nil)
    #expect(pages.settledMode(at: 319.75) == .code)
    #expect(pages.settledMode(at: 0) == .bots)
    #expect(SidebarPaging(width: 0, rightToLeft: false).settledMode(at: 0) == nil)
  }

  @Test func onlyPredominantlyHorizontalDragsBeginPaging() {
    #expect(SidebarPaging.isHorizontal(CGPoint(x: 12, y: -2)))
    #expect(SidebarPaging.isHorizontal(CGPoint(x: -8, y: 0)))
    #expect(!SidebarPaging.isHorizontal(CGPoint(x: 80, y: -65)))
    #expect(!SidebarPaging.isHorizontal(CGPoint(x: 60, y: 200)))
  }
}
