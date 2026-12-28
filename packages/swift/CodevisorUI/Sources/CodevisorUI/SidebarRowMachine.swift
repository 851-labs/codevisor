import CodevisorCore

public struct SidebarRowMachine: Equatable {
  public let name: String
  public let systemImage: String
  public let isOffline: Bool

  public init(name: String, systemImage: String, isOffline: Bool = false) {
    self.name = name
    self.systemImage = systemImage
    self.isOffline = isOffline
  }

  @MainActor
  public init?(machines: MachineController, serverId: String, showsMachine: Bool) {
    if let name = machines.offlineMachineName(for: serverId) {
      self.init(name: name, systemImage: "wifi.slash", isOffline: true)
      return
    }
    guard showsMachine, let machine = machines.machine(for: serverId) else { return nil }
    self.init(name: machine.isLocal ? "This Mac" : machine.name, systemImage: machine.icon.systemImage)
  }

  public var accessibilityLabel: String {
    isOffline ? "\(name) is offline" : "On \(name)"
  }
}
