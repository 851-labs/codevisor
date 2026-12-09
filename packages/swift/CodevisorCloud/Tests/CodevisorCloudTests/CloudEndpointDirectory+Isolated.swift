import Foundation

@testable import CodevisorCloud

extension CloudEndpointDirectory {
  static func isolated() -> CloudEndpointDirectory {
    CloudEndpointDirectory(defaults: UserDefaults(suiteName: "CloudEndpointDirectory.\(UUID().uuidString)")!)
  }

  static func isolated(skippingDiscoveryOf server: URL) -> CloudEndpointDirectory {
    let directory = isolated()
    _ = directory.claimRefresh(for: server, now: .distantFuture)
    return directory
  }
}
