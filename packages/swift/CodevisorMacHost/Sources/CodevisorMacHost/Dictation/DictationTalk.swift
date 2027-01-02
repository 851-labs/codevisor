struct DictationTalk: Equatable, Sendable {
  private enum Cut: Equatable {
    case notNeeded
    case waitingForQuiet(pieces: Int)
    case asked
  }

  private static let quietShare = 0.05
  private static let quietPieces = 2
  private static let longestWait = 60
  private static let fading = 0.995

  private(set) var words = DictationWords()
  private var loudest = 0.0
  private var quiet = 0
  private var cut = Cut.notNeeded

  mutating func read(_ reading: DictationReading) {
    words.add(reading)
    if words.cutNeeded == nil {
      cut = .notNeeded
    } else if cut == .notNeeded {
      cut = .waitingForQuiet(pieces: 0)
    }
  }

  mutating func hear(_ level: Double) -> Double? {
    loudest = max(loudest * Self.fading, level)
    quiet = level <= loudest * Self.quietShare ? quiet + 1 : 0
    guard case .waitingForQuiet(let pieces) = cut else { return nil }
    guard quiet >= Self.quietPieces || pieces >= Self.longestWait else {
      cut = .waitingForQuiet(pieces: pieces + 1)
      return nil
    }
    cut = .asked
    return words.cutNeeded
  }
}
