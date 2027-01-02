import CoreVideo
import Foundation
import ScreenSharing
import Testing

@testable import CodevisorMacHost

@MainActor
private final class OwnDevice: SimulatorStreamDevice {
  var onChange: (() -> Void)?
  var state = ScreenSharingSimulatorState(orientation: .portrait, canRotate: true)
  var screenSize: CGSize? = CGSize(width: 402, height: 874)
  private(set) var sinks: [any SimulatorFrameSink] = []
  private(set) var received: [ScreenSharingSimulatorMessage] = []
  private(set) var isClosed = false

  func startCapturing() throws {}
  func show(to sink: any SimulatorFrameSink) { sinks.append(sink) }
  func hide(from sink: any SimulatorFrameSink) { sinks.removeAll { $0 === sink } }
  func receive(_ message: ScreenSharingSimulatorMessage) { received.append(message) }
  func releaseTouches() {}
  func close() { isClosed = true }
}

@MainActor
struct SimulatorOwnPaneTests {
  private let udid = UUID().uuidString

  private func screens(
    _ device: OwnDevice, isBooted: @escaping @MainActor () throws -> Bool = { true }
  ) -> SimulatorOwnScreens {
    var dependencies = SimulatorStreamHostDependencies.live
    dependencies.isLoaded = { true }
    dependencies.isBooted = { _ in try isBooted() }
    dependencies.openDevice = { _ in device }
    dependencies.sleep = { _ in }
    return SimulatorOwnScreens(host: SimulatorStreamHost(dependencies: dependencies))
  }

  private func frame() throws -> ScreenSharingVideoFrame {
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, 64, 64, kCVPixelFormatType_32BGRA, nil, &buffer)
    return ScreenSharingVideoFrame(pixelBuffer: try #require(buffer), timestampNs: 1)
  }

  @Test func aPaneGetsTheStateAndTheNewestPictureOfItsDevice() async throws {
    let device = OwnDevice()
    let screens = screens(device)
    let pane = SimulatorOwnPane(udid: udid)
    await screens.show(pane)
    #expect(pane.wait(milliseconds: 0) == .news)
    let state = pane.takeState(ofSize: nil)
    #expect(try ScreenSharingSimulatorMessage.decode(state) == .state(device.state))
    #expect(pane.takeState(ofSize: state.count) == state)
    #expect(pane.takeState(ofSize: nil).isEmpty)
    #expect(pane.wait(milliseconds: 0) == .quiet)

    let (old, new) = (try frame(), try frame())
    for picture in [old, new] { device.sinks.forEach { $0.push(picture) } }
    #expect(pane.wait(milliseconds: 0) == .news)
    #expect(pane.takePicture() === new.pixelBuffer)
    #expect(pane.takePicture() == nil)

    device.state.orientation = .landscapeLeft
    device.onChange?()
    #expect(try ScreenSharingSimulatorMessage.decode(pane.takeState(ofSize: nil)) == .state(device.state))
    screens.send(.button(name: "home", down: true), from: pane)
    #expect(device.received == [.button(name: "home", down: true)])

    screens.hide(pane)
    #expect(device.sinks.isEmpty && device.isClosed)
    screens.send(.button(name: "home", down: false), from: pane)
    #expect(device.received.count == 1)
  }

  @Test func aPaneSaysWhyItHasNothingToShow() async {
    let off = SimulatorOwnPane(udid: udid)
    await screens(OwnDevice(), isBooted: { false }).show(off)
    #expect(off.takeEnd(ofSize: nil) == Data("nothing-to-view".utf8))

    let broken = SimulatorOwnPane(udid: udid)
    await screens(OwnDevice(), isBooted: { throw SimulatorRuntime.Failure("No such device.") }).show(broken)
    #expect(broken.takeEnd(ofSize: nil) == Data("failed No such device.".utf8))
  }

  @Test func aDeviceThatShutsDownEndsItsPane() async {
    var isBooted = true
    let device = OwnDevice()
    let screens = screens(device, isBooted: { isBooted })
    let pane = SimulatorOwnPane(udid: udid)
    await screens.show(pane)
    isBooted = false
    screens.endThoseShutDown()
    #expect(pane.takeEnd(ofSize: nil) == Data("nothing-to-view".utf8))
    #expect(device.isClosed)
  }

  @Test func aPaneThatClosedWhileItsDeviceStartedShowsNothing() async {
    let device = OwnDevice()
    let screens = screens(device)
    let pane = SimulatorOwnPane(udid: udid)
    pane.close()
    await screens.show(pane)
    #expect(device.sinks.isEmpty && device.isClosed)
    #expect(pane.wait(milliseconds: 1000) == .closed)
  }

  @Test func callsFindAPaneByItsNumber() {
    let nothing = UnsafeMutableRawBufferPointer(start: nil, count: 0)
    #expect(SimulatorCall.open.answer(7, Data("no id".utf8), nothing) == 0)
    #expect(SimulatorCall.wait.answer(7, Data(), nothing) == SimulatorOwnPane.Turn.closed.rawValue)
    #expect(SimulatorCall.picture.answer(7, Data(), nothing) == 0)
    #expect(SimulatorCall.send.answer(7, Data("{}".utf8), nothing) == 0)
  }
}
