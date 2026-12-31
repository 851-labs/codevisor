import Foundation

@MainActor
struct FeedMachines {
  let machines: MachineController

  var ready: [String] {
    let ready = machines.allMachines.filter { machines.availability(for: $0.id) == .ready }
    return (ready.filter(\.isLocal) + ready.filter { !$0.isLocal }).map(\.id)
  }

  func client(for machineId: String) -> any CodevisorServerClienting {
    machines.client(for: machineId)
  }

  func uploadLimitBytes(on machineId: String) -> Int {
    machines.statusByMachineId[machineId]?.uploadLimitBytes ?? MachineStatus.legacyUploadLimitBytes
  }

  func machineId(forKey key: String?) -> String? {
    key.flatMap(machines.machineId(forSyncKey:))
  }
}
