struct FeedPaging: Equatable, Sendable {
  enum Position: Equatable, Sendable {
    case more(before: String)
    case end
  }

  private var positions: [String: Position] = [:]

  subscript(machineId: String) -> Position? {
    get { positions[machineId] }
    set { positions[machineId] = newValue }
  }

  func next(on machineIds: [String]) -> [String: String] {
    machineIds.reduce(into: [:]) { next, id in
      if case let .more(before) = positions[id] { next[id] = before }
    }
  }

  func oldestComplete(on machineIds: [String]) -> String? {
    next(on: machineIds).values.max()
  }
}
