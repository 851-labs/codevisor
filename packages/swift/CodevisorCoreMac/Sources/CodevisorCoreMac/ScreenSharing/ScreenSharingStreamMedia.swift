import CodevisorClient
#if canImport(CodevisorCore)
  import CodevisorCore
#endif
import Foundation
import ScreenSharing
import ScreenSharingV2
import Synchronization

struct ScreenSharingStreamMedia: Equatable {
  let viewerEndpointId: String

  init(viewerEndpointId: String) {
    self.viewerEndpointId = viewerEndpointId
  }

  init?(_ request: ServerScreenSharingRequest) {
    guard request.engine == ScreenSharingEngine.v2.rawValue, let media = request.media else { return nil }
    if let app = request.app, app.key.lowercased() != media.endpointId.lowercased() { return nil }

    viewerEndpointId = media.endpointId
  }
}

extension ServerScreenSharingReply {
  static func connecting(
    _ grant: ServerScreenSharingMediaGrant, message: String? = nil, session: String? = nil
  ) -> Self {
    var reply = Self(status: "connecting", message: message)
    reply.media = grant
    reply.session = session
    return reply
  }
}

final class ScreenSharingV2LatestFrame: ScreenSharingFrameSink {
  private let router: ScreenSharingV2FrameRouter
  private let latest = Mutex<ScreenSharingVideoFrame?>(nil)

  init(router: ScreenSharingV2FrameRouter) {
    self.router = router
  }

  func push(_ frame: ScreenSharingVideoFrame) {
    latest.withLock { $0 = frame }
    router.push(frame)
  }

  func replay() {
    guard let frame = latest.withLock({ $0 }) else { return }

    router.push(frame)
  }
}
