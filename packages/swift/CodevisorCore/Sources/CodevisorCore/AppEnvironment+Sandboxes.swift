import CodevisorClient
import Foundation

extension AppEnvironment {
  public func sandboxClient(onMachine machineId: String) -> any SandboxClienting {
    let machine = machines.availability(for: machineId) == .ready ? machines.client(for: machineId) : nil
    return RoutedSandboxClient(cloud: cloud.sandboxClient, machine: machine)
  }
}
