import Foundation

public struct CloudEndpointAddresses: Codable, Equatable, Sendable {
  public var api: URL
  public var realtime: URL

  public init(api: URL, realtime: URL) {
    self.api = api
    self.realtime = realtime
  }
}

public enum CloudEndpointKind: Sendable {
  case api
  case realtime
}

public final class CloudEndpointDirectory: @unchecked Sendable {
  public static let shared = CloudEndpointDirectory(defaults: .standard)

  private let lock = NSLock()
  private let defaults: UserDefaults
  private var checkedAt: [String: Date] = [:]
  public static let refreshInterval: TimeInterval = 10 * 60

  public init(defaults: UserDefaults) {
    self.defaults = defaults
  }

  public func record(_ addresses: CloudEndpointAddresses?, for server: URL) {
    let key = Self.key(for: server)
    guard let addresses, let data = try? JSONEncoder().encode(addresses) else {
      defaults.removeObject(forKey: key)
      return
    }
    defaults.set(data, forKey: key)
  }

  public func claimRefresh(for server: URL, now: Date = Date()) -> Bool {
    let origin = Self.origin(server)
    return lock.withLock {
      if let checked = checkedAt[origin], now.timeIntervalSince(checked) < Self.refreshInterval {
        return false
      }
      checkedAt[origin] = now
      return true
    }
  }

  public func addresses(for server: URL) -> CloudEndpointAddresses? {
    guard let data = defaults.data(forKey: Self.key(for: server)) else { return nil }
    return try? JSONDecoder().decode(CloudEndpointAddresses.self, from: data)
  }

  public func baseURL(_ kind: CloudEndpointKind, for server: URL) -> URL {
    guard let addresses = addresses(for: server) else { return server }
    return kind == .api ? addresses.api : addresses.realtime
  }

  static func origin(_ url: URL) -> String {
    let text = url.absoluteString
    return text.hasSuffix("/") ? String(text.dropLast()) : text
  }

  private static func key(for server: URL) -> String {
    "CloudEndpoints.\(origin(server))"
  }
}
