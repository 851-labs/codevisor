import CodevisorClient
import CoreGraphics
import Foundation
import ScreenSharing
import ScreenSharingV2

@MainActor
final class AppPreviewPeer {
  static let framesPerSecond: Int32 = 15
  private static let bitrate = 3_000_000

  private let stream: ScreenSharingV2StreamLink
  private let viewerEndpointId: String
  nonisolated let frames: ScreenSharingV2LatestFrame

  init(size: CGSize, viewerEndpointId: String, chroma: String?) throws {
    stream = ScreenSharingV2StreamLink(
      configuration: try Self.configuration(size: size), encoder: .forViewer(chroma: chroma))
    self.viewerEndpointId = viewerEndpointId
    frames = stream.frames
  }

  var onConnectionChanged: ((String) -> Void)? {
    get { stream.link.onConnectionChanged }
    set { stream.link.onConnectionChanged = newValue }
  }

  func start(failed: @escaping @MainActor (String) -> Void) async throws -> ServerScreenSharingMediaGrant {
    try await stream.listen(for: viewerEndpointId, failed: failed)
  }

  func prepare(size: CGSize) {
    guard let configuration = try? Self.configuration(size: size) else { return }
    stream.link.updateVideoConfiguration(configuration)
  }

  func close() { stream.close() }

  private static func configuration(size: CGSize) throws -> ScreenSharingVideoConfiguration {
    try ScreenSharingVideoConfiguration(
      width: max(64, Int(size.width)), height: max(64, Int(size.height)),
      framesPerSecond: Int(framesPerSecond), bitrate: bitrate)
  }
}
