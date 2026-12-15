import CodevisorClient
import Foundation

extension AppEnvironment {
  public func loadSandboxProfiles(onMachine machineId: String) async {
    await machines.sandboxProfiles.load(composerId: machineId, from: sandboxClient(onMachine: machineId)) {
      machines.sandboxHostConnection(forServerId: $0)
    }
  }

  public func sandboxClient(onMachine machineId: String) -> any SandboxClienting {
    let machine = machines.availability(for: machineId) == .ready ? machines.client(for: machineId) : nil
    return RoutedSandboxClient(cloud: cloud.sandboxClient, machine: machine)
  }
}
