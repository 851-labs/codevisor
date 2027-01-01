import Testing
import VideoToolbox

@testable import ScreenSharingV2

@Suite struct ScreenSharingV2ChromaTests {
  @Test func aViewerThatCannotDecodeFourFourFourGetsTheVideoToolboxEncoder() {
    let vcp = [ScreenSharingV2EncoderKind.environmentKey: "vcp"]
    #expect(ScreenSharingV2EncoderKind.forViewer(chroma: "420", environment: vcp) == .videoToolbox)
    #expect(ScreenSharingV2EncoderKind.forViewer(chroma: "444", environment: vcp) == .videoProcessing)
    #expect(ScreenSharingV2EncoderKind.forViewer(chroma: nil, environment: vcp) == .videoProcessing)
  }
}

extension HardwareCodecTests {
  @Suite struct ScreenSharingV2ChromaProbeTests {
    @Test(
      .enabled(if: VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC), "No hardware HEVC decoder on this machine."))
    func theProbeDecodesItsFourFourFourKeyframeOnAMacThatDecodesFourFourFour() {
      #expect(ScreenSharingV2ChromaProbe.decodesFullChroma())
    }
  }
}

extension ScreenSharingV2ChromaTests {
  @Test func choosesTheFirstMutuallyAvailableCodec() {
    let both: Set<String> = ["h264", "hevc"]
    #expect(ScreenSharingV2Encoders.preferredCodec(both, available: { _ in true }) == .hevc)
    #expect(ScreenSharingV2Encoders.preferredCodec(both, available: { $0 == .h264 }) == .h264)
    #expect(ScreenSharingV2Encoders.preferredCodec(["h264"], available: { _ in true }) == .h264)
    #expect(ScreenSharingV2Encoders.preferredCodec(["hevc"], available: { $0 == .h264 }) == nil)
    #expect(ScreenSharingV2Encoders.preferredCodec([], available: { _ in true }) == nil)
  }
}
