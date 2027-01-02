import CodevisorClient
import CodevisorCloud
import Testing
@testable import CodevisorCore

@MainActor
@Suite("Machines of one name")
struct SameNameMachineTests {
  private static let name = "MacBook Pro"

  private func mac(
    _ deviceId: String, name: String = name, server: String? = nil, online: Bool = true,
    lastSeenAt: String = "2026-01-01T00:00:00.000Z"
  ) -> CloudMachine {
    makeCloudMachine(
      deviceId: deviceId, name: name, serverId: server ?? "machine-\(deviceId)", online: online,
      lastSeenAt: lastSeenAt)
  }

  private func listOnMac(_ machines: [CloudMachine]) -> MachineController {
    let (controller, _, provider) = makeController()
    provider.cloudMachines = machines
    controller.adoptLocalCloudIdentity(deviceId: "this-mac")
    return controller
  }

  private func listOnPhone(_ machines: [CloudMachine]) -> MachineController {
    let (controller, _, provider) = makeController(localServer: nil)
    provider.cloudMachines = machines
    return controller
  }

  @Test("A second Mac of the same name stays in the list while it is off")
  func secondMacThatIsOff() {
    let machines = [mac("this-mac"), mac("second", online: false)]

    let onMac = listOnMac(machines)
    #expect(onMac.allMachines.map(\.id) == ["local", "cloud:second"])
    #expect(onMac.allMachines.map(\.name) == ["MacBook Pro", "MacBook Pro (2)"])
    #expect(onMac.accountMachineCount == 2)

    let onPhone = listOnPhone(machines)
    #expect(Set(onPhone.allMachines.map(\.name)) == ["MacBook Pro", "MacBook Pro (2)"])
  }

  @Test("After a Mac signs in anew, only its new entry is listed, whatever the old one was called")
  func macAfterNewSignIn() {
    let machines = [
      mac("before", name: "Old Name", server: "machine-a", online: false), mac("this-mac", server: "machine-a"),
    ]

    let onMac = listOnMac(machines)
    #expect(onMac.allMachines.map(\.id) == ["local"])
    #expect(onMac.accountMachineCount == 1)
    #expect(listOnPhone(machines).allMachines.map(\.id) == ["cloud:this-mac"])
  }

  @Test("A Mac that signed in anew and a second one of the same name, which is off")
  func bothAtOnce() {
    let machines = [
      mac("before", server: "machine-a", online: false), mac("second", server: "machine-b", online: false),
      mac("this-mac", server: "machine-a"),
    ]

    let onMac = listOnMac(machines)
    #expect(onMac.allMachines.map(\.id) == ["local", "cloud:second"])
    #expect(onMac.allMachines.map(\.name) == ["MacBook Pro", "MacBook Pro (2)"])
    #expect(Set(listOnPhone(machines).allMachines.map(\.id)) == ["cloud:second", "cloud:this-mac"])
  }

  @Test("While every entry of a server is off, the one seen last is listed")
  func allEntriesAreOff() {
    let machines = [
      mac("new", server: "machine-a", online: false, lastSeenAt: "2026-02-01T00:00:00.000Z"),
      mac("before", server: "machine-a", online: false),
    ]

    #expect(listOnPhone(machines).allMachines.map(\.id) == ["cloud:new"])
    #expect(listOnMac(machines + [mac("this-mac")]).accountMachineCount == 2)
  }

  @Test("This Mac's own entry stays this Mac's while the account doesn't know yet that it is on")
  func ownEntryIsOff() {
    let machines = [
      mac("before", server: "machine-a", online: false, lastSeenAt: "2026-02-01T00:00:00.000Z"),
      mac("this-mac", server: "machine-a", online: false),
    ]

    #expect(listOnMac(machines).allMachines.map(\.id) == ["local"])
  }

  @Test("Entries whose server has no ID of its own are never taken for one another", arguments: [nil, "local"])
  func entriesWithoutAnId(serverId: String?) {
    let machines = ["a", "b"].map {
      makeCloudMachine(deviceId: $0, name: Self.name, serverId: serverId, online: $0 == "a")
    }

    #expect(listOnPhone(machines).allMachines.map(\.id) == ["cloud:a", "cloud:b"])
  }

  @Test("Every machine keeps its number whatever the order, and a chosen name is not given twice")
  func numbersStay() {
    let machines = [mac("a", name: "MacBook Pro (2)"), mac("b"), mac("c"), mac("this-mac")]

    for order in [machines, machines.reversed()] {
      let list = listOnMac(order)
      #expect(list.machine(for: "cloud:a")?.name == "MacBook Pro (2)")
      #expect(list.machine(for: "cloud:b")?.name == "MacBook Pro (3)")
      #expect(list.machine(for: "cloud:c")?.name == "MacBook Pro (4)")
    }
  }

  @Test("The number is only for telling apart: the machine keeps its real name for editing")
  func realNameIsKept() throws {
    let list = listOnMac([mac("this-mac"), mac("second")])
    let second = try #require(list.cloudMachine(forMachineId: "cloud:second"))

    #expect(second.name == "MacBook Pro")
    #expect(list.name(of: second) == "MacBook Pro (2)")
  }
}
