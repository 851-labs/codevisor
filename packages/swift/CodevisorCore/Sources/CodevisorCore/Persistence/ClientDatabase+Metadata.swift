import Foundation

extension ClientDatabase {
  public func metadata(forKey key: String) throws -> String? {
    try lock.withLock { try queryText(Self.readMetadataSql, bindings: [.text(key)]) }
  }

  public func setMetadata(_ value: String, forKey key: String) throws {
    try run(Self.writeMetadataSql, bindings: [.text(key), .text(value)])
  }

  private static let readMetadataSql = "SELECT value FROM client_metadata WHERE key = ?"
  private static let writeMetadataSql = """
    INSERT INTO client_metadata (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
    """
}
