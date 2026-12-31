import CodevisorClient
import Foundation
import Observation

@MainActor
@Observable
public final class MachineStorage {
  public private(set) var storage: ServerStorage?
  public private(set) var errorMessage: String?

  @ObservationIgnored private let client: any CodevisorServerClienting
  @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void

  public init(
    client: any CodevisorServerClienting,
    sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) {
    self.client = client
    self.sleep = sleep
  }

  public var disk: ServerStorageDisk? {
    storage.flatMap { storage in storage.disks.first { $0.id == shownDiskId } }
  }

  public var shownDiskId: String? {
    storage?.move?.diskId ?? storage?.diskId
  }

  public var isMoving: Bool { storage?.move != nil }

  public func watch() async {
    while !Task.isCancelled {
      await refresh()
      do {
        try await sleep(isMoving ? .seconds(1) : .seconds(5))
      } catch {
        return
      }
    }
  }

  public func move(to disk: ServerStorageDisk) async {
    await apply { try await self.client.moveStorage(toDisk: disk.id) }
  }

  public func cancelMove() async {
    await apply { try await self.client.cancelStorageMove() }
  }

  private func refresh() async {
    do {
      storage = try await client.storage()
      errorMessage = nil
    } catch is CancellationError {
      return
    } catch {
      guard storage == nil else { return }
      errorMessage = Self.message(for: error)
    }
  }

  private func apply(_ change: @MainActor () async throws -> ServerStorage) async {
    do {
      storage = try await change()
      errorMessage = nil
    } catch {
      errorMessage = Self.message(for: error)
    }
  }

  private static func message(for error: any Error) -> String {
    if case CodevisorServerClientError.httpStatus(404, _) = error {
      return "Update Codevisor on this machine to choose a disk."
    }
    return serverErrorMessage(error)
  }
}
