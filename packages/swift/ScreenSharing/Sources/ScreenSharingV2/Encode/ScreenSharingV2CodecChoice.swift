import ScreenSharing
import VideoToolbox

extension ScreenSharingV2Encoders {
  public static func preferredCodec(_ offered: Set<String>) -> ScreenSharingVideoCodec? {
    preferredCodec(offered) { codec in
      let factory = ScreenSharingVideoToolboxSessionFactory(
        width: 640, height: 480, framesPerSecond: 60, bitrate: ScreenSharingV2Profile.openingBitrate,
        longTermReferences: codec == .hevc, codec: codec)
      guard let session = try? factory.make() else { return false }
      VTCompressionSessionInvalidate(session)
      return true
    }
  }

  static func preferredCodec(
    _ offered: Set<String>, available: (ScreenSharingVideoCodec) -> Bool
  ) -> ScreenSharingVideoCodec? {
    [ScreenSharingVideoCodec.hevc, .h264].first { offered.contains($0.rawValue) && available($0) }
  }
}
