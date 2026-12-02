import Foundation

final class NavigationWriteHistory: @unchecked Sendable {
  private let lock = NSLock()
  private var written: [String: ServerNavigationSnapshot] = [:]
  private var changedSinceLaunch: Set<String> = []

  func previous(machineId: String) -> ServerNavigationSnapshot? {
    lock.withLock { written[machineId] }
  }

  func record(_ snapshot: ServerNavigationSnapshot?, machineId: String) {
    lock.withLock {
      written[machineId] = snapshot
      changedSinceLaunch.insert(machineId)
    }
  }

  func adoptStored(_ snapshots: [String: ServerNavigationSnapshot]) {
    lock.withLock {
      for (machineId, snapshot) in snapshots where !changedSinceLaunch.contains(machineId) {
        written[machineId] = snapshot
      }
    }
  }

  func takeAll() -> [String: ServerNavigationSnapshot] {
    lock.withLock {
      defer { written = [:] }
      return written
    }
  }
}
