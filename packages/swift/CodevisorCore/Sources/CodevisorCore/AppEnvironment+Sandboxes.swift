import CodevisorClient
import Foundation

extension AppEnvironment {
  public func refreshSandboxProjects() async {
    await cloudProjects.refresh()
  }

  public func loadSandboxProfiles(onMachine machineId: String) async {
    await machines.sandboxProfiles.load(composerId: machineId, from: sandboxClient(onMachine: machineId)) {
      machines.sandboxHostConnection(forServerId: $0)
    }
  }

  public func sandboxClient(onMachine machineId: String) -> any SandboxClienting {
    let machine = machines.availability(for: machineId) == .ready ? machines.chatMachine(for: machineId) : nil
    guard let machine else { return RoutedSandboxClient(cloud: cloud.sandboxClient, machine: nil) }
    return RoutedSandboxClient(cloud: cloud.sandboxClient, machine: machines.client(for: machine.id))
  }
}
