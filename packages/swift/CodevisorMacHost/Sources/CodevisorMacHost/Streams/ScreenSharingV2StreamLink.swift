import CodevisorClient
import Foundation
import ScreenSharing
import ScreenSharingV2

extension ScreenSharingStreamIdentity {
  static var offersV2: Bool { ScreenConnection.key != nil }
  static func mediaEndpointKey() async -> String? { ScreenConnection.key }
}

@MainActor
final class ScreenSharingV2StreamLink {
  private static var next = UInt64.max
  let link: ScreenSharingV2HostLink
  nonisolated let frames: ScreenSharingV2LatestFrame
  private var connection: ScreenConnection?
  private var accepting: Task<Void, Never>?

  init(configuration: ScreenSharingVideoConfiguration, encoder: ScreenSharingV2EncoderKind) {
    link = ScreenSharingV2HostLink(configuration: configuration, metrics: ScreenSharingMetrics()) {
      configuration, metrics in
      try await ScreenSharingV2Encoders.make(encoder, configuration: configuration, metrics: metrics)
    }
    frames = ScreenSharingV2LatestFrame(router: link.frameRouter)
  }

  func listen(
    for viewerEndpointId: String, failed: @escaping @MainActor (String) -> Void
  ) async throws -> ServerScreenSharingMediaGrant {
    let token = ScreenSharingHostChallenges.randomHex()
    let (addresses, continuation) = AsyncStream<Data>.makeStream()
    let connection = ScreenConnection(id: Self.next, viewer: viewerEndpointId, token: token) { continuation.yield($0) }
    Self.next -= 1
    self.connection = connection
    try connection.listen()
    accepting = Task { [link, frames] in
      defer { continuation.finish() }
      do {
        try await link.accept(connection) { candidate in
          ScreenSharingHostChallenges.token(token, matches: candidate) ? nil : "This stream ended."
        }
        frames.replay()
      } catch {
        if !Task.isCancelled { failed("The viewer couldn't connect.") }
      }
    }
    for await data in addresses {
      let address = try JSONDecoder().decode(ServerScreenSharingMediaAddress.self, from: data)
      return .init(
        endpointId: address.endpointId, relayUrl: address.relayUrl, directAddrs: address.directAddrs, token: token)
    }
    throw CancellationError()
  }

  func close() {
    accepting?.cancel()
    link.close()
    connection?.close()
    connection = nil
  }
}
