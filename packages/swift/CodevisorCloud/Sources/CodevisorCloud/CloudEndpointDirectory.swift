import CodevisorClient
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
  public static let unreachableInterval: TimeInterval = 5 * 60

  private let lock = NSLock()
  private let defaults: UserDefaults
  private var unreachableUntil: [String: Date] = [:]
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

  public func baseURL(_ kind: CloudEndpointKind, for server: URL, now: Date = Date()) -> URL {
    guard let addresses = addresses(for: server) else { return server }
    let advertised = kind == .api ? addresses.api : addresses.realtime
    let until = lock.withLock { unreachableUntil[Self.origin(advertised)] }
    if let until, until > now { return server }
    return advertised
  }

  public func markUnreachable(_ url: URL, now: Date = Date()) {
    let origin = Self.origin(url)
    lock.withLock { unreachableUntil[origin] = now.addingTimeInterval(Self.unreachableInterval) }
    Log.cloud.error("Cloud address \(origin, privacy: .public) is unreachable; using the server address for a while")
  }

  public static func isUnreachable(_ error: any Error) -> Bool {
    guard let error = error as? URLError else { return false }
    return unreachableCodes.contains(error.code)
  }

  private static let unreachableCodes: Set<URLError.Code> = [
    .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .timedOut,
    .networkConnectionLost, .secureConnectionFailed, .cannotLoadFromNetwork,
  ]

  static func origin(_ url: URL) -> String {
    let text = url.absoluteString
    return text.hasSuffix("/") ? String(text.dropLast()) : text
  }

  private static func key(for server: URL) -> String {
    "CloudEndpoints.\(origin(server))"
  }
}
