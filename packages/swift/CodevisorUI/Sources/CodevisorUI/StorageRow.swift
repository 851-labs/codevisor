import CodevisorCore
import SwiftUI

struct StorageRow: View {
  let machine: CodevisorMachine
  @State private var storage: MachineStorage
  @State private var destination: ServerStorageDisk?

  init(machine: CodevisorMachine, client: any CodevisorServerClienting) {
    self.machine = machine
    _storage = State(initialValue: MachineStorage(client: client))
  }

  var body: some View {
    HStack(spacing: 10) {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        MachineIconView(machineId: machine.id)
        VStack(alignment: .leading, spacing: 2) {
          Text(machine.name)
          StorageStatus(storage: storage)
        }
      }
      Spacer(minLength: 0)
      StorageDiskPicker(storage: storage) { destination = $0 }
    }
    .task { await storage.watch() }
    .alert("Move to “\(destination?.name ?? "")”?", isPresented: isConfirming, presenting: destination) { disk in
      Button("Move") { Task { await storage.move(to: disk) } }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text(
        "All workspaces and cloned projects on \(machine.name) will move. You can keep working while they copy. At the end, chats pause for a moment and open terminals restart."
      )
    }
  }

  private var isConfirming: Binding<Bool> {
    Binding(get: { destination != nil }, set: { if !$0 { destination = nil } })
  }
}
