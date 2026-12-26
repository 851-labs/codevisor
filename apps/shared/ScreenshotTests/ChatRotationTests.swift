#if os(iOS)
  import XCTest

  @MainActor
  final class ChatRotationTests: XCTestCase {
    private let app = XCUIApplication()
    private let rotations: [UIDeviceOrientation] = [.landscapeLeft, .portrait, .landscapeRight, .portrait]

    override func setUp() async throws {
      continueAfterFailure = false
      XCUIDevice.shared.orientation = .portrait
      app.launchEnvironment["CODEVISOR_APP_STORE_SCREENSHOTS"] = "1"
      app.launchEnvironment["CODEVISOR_SCREENSHOT_SCENE"] = "projects"
      app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-ApplePersistenceIgnoreState", "YES"]
      app.launch()
      XCTAssertTrue(app.buttons["New chat"].waitForExistence(timeout: 30))
    }

    override func tearDown() async throws {
      app.terminate()
      XCUIDevice.shared.orientation = .portrait
    }

    func testNewChatKeepsItsDraftWhenRotating() {
      app.buttons["New chat"].tap()
      XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
      app.typeText("Draft")

      for orientation in rotations {
        rotate(to: orientation)
        XCTAssertEqual(app.textViews.firstMatch.value as? String, "Draft")
      }

      app.typeText(" preserved")
      XCTAssertEqual(app.textViews.firstMatch.value as? String, "Draft preserved")
    }

    func testOpenChatStaysVisibleWhenRotating() {
      let row = app.descendants(matching: .any).matching(
        NSPredicate(format: "label CONTAINS %@", "Add skin tones to the picker")
      ).firstMatch
      XCTAssertTrue(row.waitForExistence(timeout: 10))
      row.tap()
      let reply = app.descendants(matching: .any).matching(
        NSPredicate(format: "label CONTAINS %@", "Skin tones are in the picker.")
      ).firstMatch
      XCTAssertTrue(reply.waitForExistence(timeout: 10))

      for orientation in rotations {
        rotate(to: orientation)
        XCTAssertTrue(reply.waitForExistence(timeout: 10))
      }
    }

    private func rotate(to orientation: UIDeviceOrientation) {
      XCUIDevice.shared.orientation = orientation
      let landscape = orientation.isLandscape
      let rotated = NSPredicate { element, _ in
        guard let frame = (element as? XCUIElement)?.frame else { return false }
        return (frame.width > frame.height) == landscape
      }
      let settled = XCTNSPredicateExpectation(predicate: rotated, object: app.windows.firstMatch)
      XCTAssertEqual(XCTWaiter().wait(for: [settled], timeout: 10), .completed)
    }
  }
#endif
