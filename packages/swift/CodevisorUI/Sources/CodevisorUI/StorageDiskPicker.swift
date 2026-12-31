import CodevisorCore
import SwiftUI

struct StorageDiskPicker: View {
  let storage: MachineStorage
  let onSelect: (ServerStorageDisk) -> Void

  var body: some View {
    if let disks = storage.storage?.disks, disks.count > 1 {
      Picker("Storage disk", selection: selection) {
        ForEach(disks) { disk in
          Label(disk.name, systemImage: disk.symbol).tag(Optional(disk.id))
        }
      }
      .labelsHidden()
      .fixedSize()
      .disabled(storage.isMoving || storage.storage?.connected == false)
    } else if let disk = storage.disk {
      Text(disk.name)
    }
  }

  private var selection: Binding<String?> {
    Binding(
      get: { storage.shownDiskId },
      set: { id in
        guard id != storage.shownDiskId, let disk = storage.storage?.disks.first(where: { $0.id == id }) else { return }
        onSelect(disk)
      }
    )
  }
}

extension ServerStorageDisk {
  fileprivate var symbol: String {
    switch kind {
    case .internal: "internaldrive"
    case .external: "externaldrive"
    case .network: "externaldrive.connected.to.line.below"
    }
  }
}
