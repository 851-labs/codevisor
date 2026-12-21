import CoreGraphics
import Testing
@testable import CodevisorUI

struct ComposerAccessoryRowTests {
  @Test func macControlsMoveOnlyWhenTheLeadingPillsReachTheCenter() {
    let pillsWidth: CGFloat = 220
    let onePill = ComposerAccessoryRow.Placement(width: 440, pillsWidth: 100, controlsWidth: 40, centersControls: true)
    let bothPills = ComposerAccessoryRow.Placement(
      width: 440, pillsWidth: pillsWidth, controlsWidth: 40, centersControls: true)

    #expect(onePill.controlsLeft == 200)
    #expect(bothPills.controlsLeft == pillsWidth + ComposerGlassStyle.clusterSpacing)
    #expect(bothPills.pillsTop == 0)
  }

  @Test func phoneKeepsScrollToBottomAtTheTrailingEdgeBesideBothPills() {
    let placement = ComposerAccessoryRow.Placement(
      width: 320, pillsWidth: 245, controlsWidth: 44, centersControls: false)

    #expect(placement.controlsLeft == 276)
    #expect(placement.pillsTop == 0)
  }

  @Test(arguments: [true, false])
  func collapseAndScrollControlsMoveAboveThePillsWhenSpaceRunsOut(centersControls: Bool) {
    let placement = ComposerAccessoryRow.Placement(
      width: 360, pillsWidth: 245, controlsWidth: 190, centersControls: centersControls)

    #expect(placement.pillsTop >= ComposerAccessoryRow.height + ComposerGlassStyle.clusterSpacing)
    #expect(placement.controlsLeft >= 0)
    #expect(placement.controlsLeft + 190 <= 360)
  }
}
