struct SimulatorCrownTurn {
  private static let stepsPerTurn = 16.0
  private var fractionTheWatchWouldDrop = 0.0

  mutating func steps(scrolledUp delta: Double) -> Double {
    let turn = fractionTheWatchWouldDrop - delta * Self.stepsPerTurn
    let steps = turn.rounded(.towardZero)
    fractionTheWatchWouldDrop = turn - steps
    return steps
  }
}
