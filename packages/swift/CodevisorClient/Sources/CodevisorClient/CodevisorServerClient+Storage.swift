import Foundation

public struct ServerStorageDisk: Decodable, Equatable, Hashable, Sendable, Identifiable {
  public enum Kind: String, Decodable, Sendable {
    case `internal`, external, network
  }

  public var id: String
  public var name: String
  public var kind: Kind
  public var folder: String
  public var freeBytes: Int64?

  public init(id: String, name: String, kind: Kind, folder: String, freeBytes: Int64? = nil) {
    self.id = id
    self.name = name
    self.kind = kind
    self.folder = folder
    self.freeBytes = freeBytes
  }
}

public struct ServerStorageMove: Decodable, Equatable, Sendable {
  public enum State: String, Decodable, Sendable {
    case copying, switching, cleaning
  }

  public var state: State
  public var diskId: String
  public var copiedBytes: Int64
  public var totalBytes: Int64

  public init(state: State, diskId: String, copiedBytes: Int64 = 0, totalBytes: Int64 = 0) {
    self.state = state
    self.diskId = diskId
    self.copiedBytes = copiedBytes
    self.totalBytes = totalBytes
  }
}

public struct ServerStorage: Decodable, Equatable, Sendable {
  public var diskId: String
  public var connected: Bool
  public var disks: [ServerStorageDisk]
  public var move: ServerStorageMove?
  public var failure: String?

  public init(
    diskId: String,
    connected: Bool = true,
    disks: [ServerStorageDisk],
    move: ServerStorageMove? = nil,
    failure: String? = nil
  ) {
    self.diskId = diskId
    self.connected = connected
    self.disks = disks
    self.move = move
    self.failure = failure
  }
}

private struct MoveStorageBody: Encodable {
  var diskId: String
}

extension CodevisorServerClient {
  public func storage() async throws -> ServerStorage {
    try await get("/v1/storage")
  }

  public func moveStorage(toDisk diskId: String) async throws -> ServerStorage {
    try await send("/v1/storage", method: "PUT", body: MoveStorageBody(diskId: diskId))
  }

  public func cancelStorageMove() async throws -> ServerStorage {
    try await send("/v1/storage/move", method: "DELETE", body: Optional<MoveStorageBody>.none)
  }
}
