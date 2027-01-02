import CodevisorClient

enum MachineNames {
  static func toldApart(_ machines: [CodevisorMachine]) -> [CodevisorMachine] {
    let chosen = Set(machines.map(\.name))
    guard chosen.count < machines.count else { return machines }

    var taken = Set(machines.filter(\.isLocal).map(\.name))
    var names: [CodevisorMachine.ID: String] = [:]
    for machine in machines.filter({ !$0.isLocal }).sorted(by: { $0.id < $1.id }) {
      let name = freeName(for: machine.name, taken: taken, chosen: chosen)
      taken.insert(name)
      names[machine.id] = name
    }
    return machines.map { renamed($0, to: names[$0.id]) }
  }

  private static func freeName(for name: String, taken: Set<String>, chosen: Set<String>) -> String {
    guard !name.isEmpty, taken.contains(name) else { return name }

    var number = 2
    while taken.contains(numbered(name, number)) || chosen.contains(numbered(name, number)) { number += 1 }
    return numbered(name, number)
  }

  private static func numbered(_ name: String, _ number: Int) -> String { "\(name) (\(number))" }

  private static func renamed(_ machine: CodevisorMachine, to name: String?) -> CodevisorMachine {
    guard let name else { return machine }

    var machine = machine
    machine.name = name
    return machine
  }
}
