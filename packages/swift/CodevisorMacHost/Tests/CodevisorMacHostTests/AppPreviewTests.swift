import CoreGraphics
import Testing

@testable import CodevisorMacHost

struct AppPreviewTests {
  @Test func aWindowKeepsItsShapeUpToTheLargestPicture() {
    #expect(appPreviewSize(window: CGSize(width: 640, height: 400), scale: 2) == CGSize(width: 1280, height: 800))
    #expect(appPreviewSize(window: CGSize(width: 1920, height: 1200), scale: 2) == CGSize(width: 1920, height: 1200))
    #expect(appPreviewSize(window: CGSize(width: 301, height: 201), scale: 1) == CGSize(width: 300, height: 200))
    #expect(appPreviewSize(window: .zero, scale: 2) == CGSize(width: 640, height: 360))
  }

  @Test func onlyAChatNamesALiveView() {
    let chat = "0F7C4F0A-6F0E-4B7E-9C55-0B9A3E1D2C4B"
    #expect(AppPreviewTarget.sessionID(from: "computer-use:" + chat) == chat.lowercased())
    #expect(AppPreviewTarget.sessionID(from: "computer-use:other") == nil)
    #expect(AppPreviewTarget.sessionID(from: "simulator:" + chat) == nil)
    #expect(AppPreviewTarget.sessionID(from: nil) == nil)
  }
}
