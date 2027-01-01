import Testing

@testable import CodevisorMacHost

struct SimulatorInputTests {
  @Test func legacyInputUsesTheDeviceHIDTarget() {
    typealias Target = SimulatorRuntime.LegacyHID.Target
    #expect(Target(family: "Apple TV").rawValue == 11)
    #expect(Target(family: "iPhone").rawValue == 50)
    #expect(Target(family: "iPad").rawValue == 50)
  }
}
