import Foundation

struct DictationPart: Equatable, Sendable {
  var text: String
  var start: Double
  var end: Double

  var middle: Double { (start + end) / 2 }
}

enum DictationReading: Equatable, Sendable {
  case guess(DictationPart)
  case quick([DictationPart])
  case better(DictationPart)
}

struct DictationWords: Equatable, Sendable {
  private static let sameMoment = 0.05

  private var better = ""
  private var betterEnd = 0.0
  private var waiting: [DictationPart] = []
  private var quick: [[DictationPart]] = []
  private var guess: DictationPart?

  var news: DictationNews {
    let settled = DictationText.joined(better, quickText)
    let whole = DictationText.joined(settled, guess?.text ?? "")
    return .words(settled: settled, unsure: String(whole.dropFirst(settled.count)))
  }

  var cutNeeded: Double? { waiting.last?.end }

  mutating func add(_ reading: DictationReading) {
    switch reading {
    case .guess(let part): guess = part
    case .quick(let parts):
      quick.append(parts)
      guess = nil
    case .better(let part): waiting.append(part)
    }
    while let next = waiting.first, isPast(next.end) {
      accept(next)
      waiting.removeFirst()
    }
    quick = quick.map { $0.filter { $0.middle >= betterEnd } }.filter { !$0.isEmpty }
  }

  mutating func end() {
    waiting.forEach { accept($0) }
    waiting = []
    if better.isEmpty { better = DictationText.joined(quickText, guess?.text ?? "") }
    quick = []
    guess = nil
  }

  private var quickText: String {
    quick.reduce("") { DictationText.joined($0, $1.map(\.text).joined()) }
  }

  private func isPast(_ moment: Double) -> Bool {
    guard let guess else { return true }
    return moment <= guess.start + Self.sameMoment
  }

  private mutating func accept(_ part: DictationPart) {
    better = DictationText.joined(better, part.text)
    betterEnd = part.end
  }
}
