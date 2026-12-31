import CodevisorCore
import SwiftUI

public struct StorageSection: View {
  @Environment(AppEnvironment.self) private var environment
  private let machines: [CodevisorMachine]

  public init(machines: [CodevisorMachine]) {
    self.machines = machines
  }

  public var body: some View {
    if !machines.isEmpty {
      Section {
        ForEach(machines, id: \.id) { machine in
          StorageRow(machine: machine, client: environment.machines.client(for: machine.id))
            .id(machine.id)
        }
      } header: {
        Text("Storage")
      } footer: {
        Text("Where Codevisor keeps workspaces and cloned projects. Folders you added yourself never move.")
      }
    }
  }
}
