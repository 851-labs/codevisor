import Testing

@testable import CodevisorMacHost

struct SimulatorInputTests {
  @Test func legacyInputUsesTheDeviceHIDTarget() {
    typealias Target = SimulatorRuntime.LegacyHID.Target
    #expect(Target(family: "Apple TV").rawValue == 11)
    #expect(Target(family: "iPhone").rawValue == 50)
    #expect(Target(family: "iPad").rawValue == 50)
  }

  @Test func slowScrollingTurnsTheCrownAsFarAsFastScrolling() {
    var slow = SimulatorCrownTurn()
    var fast = SimulatorCrownTurn()

    let steps = (0..<64).map { _ in slow.steps(scrolledUp: 1.0 / 32) }

    #expect(steps.reduce(0, +) == -32)
    #expect(steps.allSatisfy { $0 == $0.rounded() })
    #expect(fast.steps(scrolledUp: 2) == -32)
    #expect(fast.steps(scrolledUp: -0.5) == 8)
  }
}
