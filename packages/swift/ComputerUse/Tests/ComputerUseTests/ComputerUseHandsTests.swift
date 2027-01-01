import AppKit
import CoreGraphics
import Testing
@testable import ComputerUse

@Suite("Computer Use coordinates")
struct ComputerUseHandsTests {
  @Test("Matches installed apps by native Computer Use identifiers")
  func installedApplicationIdentifiers() {
    let calculator = ComputerUseApplicationIdentity(
      id: "com.apple.calculator",
      displayName: "Calculator",
      path: "/System/Applications/Calculator.app"
    )

    #expect(
      computerUseApplicationMatchScore(
        query: "Calculator",
        identity: calculator
      ) == 0)
    #expect(
      computerUseApplicationMatchScore(
        query: "com.apple.calculator",
        identity: calculator
      ) == 0)
    #expect(
      computerUseApplicationMatchScore(
        query: "/System/Applications/Calculator.app",
        identity: calculator
      ) == 0)
    #expect(
      computerUseApplicationMatchScore(
        query: "Calcul",
        identity: calculator
      ) == 1)
    #expect(
      computerUseApplicationMatchScore(
        query: "Notes",
        identity: calculator
      ) == nil)
  }

  @Test("Allows Codevisor while continuing to protect credential managers")
  func protectedApplicationIdentities() {
    #expect(
      !computerUseApplicationIsProtected(
        ComputerUseApplicationIdentity(
          id: "com.851labs.Codevisor.Development",
          displayName: "Codevisor Dev",
          path: "/Applications/Codevisor Dev.app"
        )))
    #expect(
      computerUseApplicationIsProtected(
        ComputerUseApplicationIdentity(
          id: "com.1password.1password",
          displayName: "1Password",
          path: "/Applications/1Password.app"
        )))
  }

  @Test("Searches system, global, and user application directories")
  func installedApplicationRoots() {
    let home = URL(fileURLWithPath: "/Users/example", isDirectory: true)
    let roots = computerUseApplicationSearchRoots(homeDirectory: home).map(\.path)

    #expect(roots.contains("/Applications"))
    #expect(roots.contains("/System/Applications"))
    #expect(roots.contains("/System/Library/CoreServices/Applications"))
    #expect(roots.contains("/Users/example/Applications"))
  }

  @Test("Maps Retina screenshot pixels back to logical window points")
  func mapsRetinaScreenshotCoordinates() {
    let point = computerUseScreenshotPoint(
      x: 656,
      y: 422,
      screenshotPixelSize: CGSize(width: 1_312, height: 844),
      windowFrame: CGRect(x: 500, y: 77, width: 656, height: 422)
    )

    #expect(point == CGPoint(x: 828, y: 288))
  }

  @Test("Reports accessibility frames in screenshot pixels")
  func mapsAccessibilityFramesToScreenshotCoordinates() {
    let frame = computerUseScreenshotFrame(
      screenFrame: CGRect(x: 664, y: 161, width: 120, height: 44),
      screenshotPixelSize: CGSize(width: 1_312, height: 844),
      windowFrame: CGRect(x: 500, y: 77, width: 656, height: 422)
    )

    #expect(frame == CGRect(x: 328, y: 168, width: 240, height: 88))
  }

  @Test("Recognizes Chromium-class app identities without classifying Safari")
  func identifiesChromiumTargets() {
    #expect(
      computerUseUsesChromiumInput(
        appName: "Google Chrome",
        bundleIdentifier: "com.google.Chrome",
        executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      ))
    #expect(
      computerUseUsesChromiumInput(
        appName: "Arc",
        bundleIdentifier: "company.thebrowser.Browser",
        executablePath: nil
      ))
    #expect(
      !computerUseUsesChromiumInput(
        appName: "Safari",
        bundleIdentifier: "com.apple.Safari",
        executablePath: "/Applications/Safari.app/Contents/MacOS/Safari"
      ))
  }

  @Test("Builds the Chromium primer and target click as one explicit sequence")
  func chromiumClickSequence() {
    let target = CGPoint(x: 840, y: 610)
    let local = CGPoint(x: 340, y: 533)
    let steps = computerUseChromiumClickPlan(
      point: target,
      windowPoint: local,
      count: 2
    )

    #expect(steps.count == 7)
    #expect(
      steps[0]
        == ComputerUseChromiumClickStep(
          kind: .move,
          point: target,
          windowPoint: local,
          phase: 2,
          clickState: 0,
          delayAfterMilliseconds: 15
        ))
    #expect(steps[1].point == CGPoint(x: -1, y: -1))
    #expect(steps[1].kind == .down)
    #expect(steps[2].kind == .up)
    #expect(steps[2].delayAfterMilliseconds == 100)
    #expect(steps[3].clickState == 1)
    #expect(steps[5].clickState == 2)
    #expect(steps[6].delayAfterMilliseconds == 0)
  }

  @Test("Matches native Computer Use modifier aliases")
  func modifierAliases() {
    #expect(computerUseModifierFlag(named: "super") == .maskCommand)
    #expect(computerUseModifierFlag(named: "meta") == .maskCommand)
    #expect(computerUseModifierFlag(named: "control") == .maskControl)
    #expect(computerUseModifierFlag(named: "alt") == .maskAlternate)
    #expect(computerUseModifierFlag(named: "shift") == .maskShift)
    #expect(computerUseModifierFlag(named: "hyper") == nil)
  }

  @Test("Matches native Computer Use mouse-button aliases")
  func mouseButtonAliases() {
    #expect(computerUseMouseButton(named: "left") == "left")
    #expect(computerUseMouseButton(named: "l") == "left")
    #expect(computerUseMouseButton(named: "right") == "right")
    #expect(computerUseMouseButton(named: "r") == "right")
    #expect(computerUseMouseButton(named: "middle") == "middle")
    #expect(computerUseMouseButton(named: "m") == "middle")
    #expect(computerUseMouseButton(named: "side") == nil)
  }

  @Test("Maps clicks through a snapshot only when it captured the target window")
  func snapshotWindowIdentity() {
    #expect(computerUseSnapshotMatchesWindow(snapshotWindowID: 42, targetWindowID: 42))
    #expect(!computerUseSnapshotMatchesWindow(snapshotWindowID: 42, targetWindowID: 43))
    #expect(!computerUseSnapshotMatchesWindow(snapshotWindowID: nil, targetWindowID: 42))
    #expect(!computerUseSnapshotMatchesWindow(snapshotWindowID: 42, targetWindowID: nil))
    #expect(!computerUseSnapshotMatchesWindow(snapshotWindowID: nil, targetWindowID: nil))
  }

  @Test("Mirrors an upside-down frame back onto the control it names")
  func mirrorsFlippedFrames() {
    let window = CGRect(x: 2_540, y: 30, width: 1_300, height: 1_007)
    let reported = CGRect(x: 955, y: 317.5, width: 77, height: 74.86)
    let corrected = computerUseMirroredFrame(reported, in: window)

    #expect(corrected.minX == reported.minX)
    #expect(corrected.width == reported.width)
    #expect(corrected.height == reported.height)
    #expect(abs(corrected.midY - (window.minY + window.maxY - reported.midY)) < 0.001)
    #expect(reported.midY < window.midY)
    #expect(corrected.midY > window.midY)
    #expect(abs(corrected.midY - 712.07) < 0.5)
    let round = computerUseMirroredFrame(corrected, in: window)
    #expect(abs(round.minY - reported.minY) < 0.001)
  }

  @Test("Only corrects orientation when the evidence is decisive")
  func flippedFrameVerdict() {
    #expect(computerUseFramesAreFlipped(directHits: 0, mirroredHits: 14, samples: 14))
    #expect(!computerUseFramesAreFlipped(directHits: 8, mirroredHits: 0, samples: 8))
    #expect(!computerUseFramesAreFlipped(directHits: 0, mirroredHits: 0, samples: 6))
    #expect(!computerUseFramesAreFlipped(directHits: 3, mirroredHits: 4, samples: 10))
    #expect(!computerUseFramesAreFlipped(directHits: 0, mirroredHits: 2, samples: 2))
  }

  @Test("Agent event sources isolate hardware state and keep physical input enabled")
  func agentInputDoesNotSuppressTheHuman() throws {
    let source = try computerUseEventSource()
    #expect(source.sourceStateID != .hidSystemState)
    #expect(source.sourceStateID != .combinedSessionState)
    #expect(source.userData == ComputerUseForeground.eventTag)
    #expect(source.localEventsSuppressionInterval == 0)
    let permitted: CGEventFilterMask = [
      .permitLocalMouseEvents, .permitLocalKeyboardEvents, .permitSystemDefinedEvents,
    ]
    #expect(source.getLocalEventsFilterDuringSuppressionState(.eventSuppressionStateSuppressionInterval) == permitted)
    #expect(source.getLocalEventsFilterDuringSuppressionState(.eventSuppressionStateRemoteMouseDrag) == permitted)
  }
}
