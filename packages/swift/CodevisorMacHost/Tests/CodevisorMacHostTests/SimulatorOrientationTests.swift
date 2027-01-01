import Testing

@testable import CodevisorMacHost

struct SimulatorOrientationTests {
  @Test func legacyOrientationEventKeepsLandscapeContentUpright() {
    #expect(SimulatorDeviceControl.gsEventValue(.landscapeRight) == 4)
    #expect(SimulatorDeviceControl.gsEventValue(.landscapeLeft) == 3)
  }
}
