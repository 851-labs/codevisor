struct DictationSound: Equatable, Sendable {
  static let samplesPerSecond = 16_000
  static let samplesInPiece = samplesPerSecond / 20

  let samples: [Int16]

  var level: Double { Double(samples.map(\.magnitude).max() ?? 0) / 32768 }
}

struct DictationPieces {
  private var gathered: [Int16] = []

  mutating func add(_ samples: [Int16]) -> [DictationSound] {
    gathered += samples
    var full: [DictationSound] = []
    while gathered.count >= DictationSound.samplesInPiece {
      full.append(DictationSound(samples: Array(gathered.prefix(DictationSound.samplesInPiece))))
      gathered.removeFirst(DictationSound.samplesInPiece)
    }
    return full
  }

  mutating func rest() -> DictationSound? {
    defer { gathered = [] }
    return gathered.isEmpty ? nil : DictationSound(samples: gathered)
  }
}
