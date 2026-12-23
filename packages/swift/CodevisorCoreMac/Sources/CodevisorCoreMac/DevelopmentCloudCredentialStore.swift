#if DEBUG
  import CodevisorCore
  import Foundation

  struct DevelopmentCloudCredentialStore: CloudCredentialStore {
    private let directory: URL

    init(clientData: URL) {
      directory = clientData.appendingPathComponent("LocalDevCloud", isDirectory: true)
    }

    func token() throws -> String? {
      try read(.session)
    }

    func saveToken(_ token: String) throws {
      try save(token, as: .session)
    }

    func removeToken() throws {
      try remove(.session)
    }

    func legacyServerURL() throws -> URL? { nil }

    func removeLegacyServerURL() throws {}

    func appDeviceId() throws -> String? {
      try read(.device)
    }

    func saveAppDeviceId(_ id: String) throws {
      try save(id, as: .device)
    }

    func appSecretKey() throws -> Data? {
      try read(.secret)
    }

    func saveAppSecretKey(_ key: Data) throws {
      try save(key, as: .secret)
    }

    func pinnedMachineKeys() throws -> [String: String] {
      try read(.pins) ?? [:]
    }

    func savePinnedMachineKeys(_ pins: [String: String]) throws {
      try save(pins, as: .pins)
    }

    func loadRoster() -> CachedRoster? {
      try? read(.roster)
    }

    func saveRoster(_ roster: CachedRoster) {
      try? save(roster, as: .roster)
    }

    func clearRoster() {
      try? remove(.roster)
    }

    private enum Item: String {
      case session, device, secret, pins, roster
    }

    private func read<Value: Decodable>(_ item: Item) throws -> Value? {
      do {
        let data = try Data(contentsOf: directory.appendingPathComponent(item.rawValue))
        return try JSONDecoder().decode(Value.self, from: data)
      } catch CocoaError.fileReadNoSuchFile {
        return nil
      }
    }

    private func save(_ value: some Encodable, as item: Item) throws {
      let files = FileManager.default
      try files.createDirectory(
        at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      let file = directory.appendingPathComponent(item.rawValue)
      try JSONEncoder().encode(value).write(to: file, options: .atomic)
      try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    private func remove(_ item: Item) throws {
      do {
        try FileManager.default.removeItem(at: directory.appendingPathComponent(item.rawValue))
      } catch CocoaError.fileNoSuchFile {}
    }
  }
#endif
