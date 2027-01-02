import Foundation

enum DictationFailure: Error, Equatable, Sendable {
  case microphoneDenied, noDevice, unavailable
  case refused(String)
}

enum DictationNews: Equatable, Sendable {
  case preparing(Double)
  case listening
  case level(Double)
  case words(settled: String, unsure: String)
  case done
  case failed(DictationFailure)

  struct Letter: Encodable, Equatable, Sendable {
    let type: String
    var done: Double?
    var level: Double?
    var settled: String?
    var unsure: String?
    var reason: String?
    var message: String?
  }

  var letter: Letter {
    switch self {
    case .preparing(let done): Letter(type: "preparing", done: done)
    case .listening: Letter(type: "listening")
    case .level(let level): Letter(type: "level", level: level)
    case .words(let settled, let unsure): Letter(type: "words", settled: settled, unsure: unsure)
    case .done: Letter(type: "done")
    case .failed(.microphoneDenied): Letter(type: "failed", reason: "microphone-denied")
    case .failed(.noDevice): Letter(type: "failed", reason: "no-device")
    case .failed(.unavailable): Letter(type: "failed", reason: "unavailable")
    case .failed(.refused(let why)): Letter(type: "failed", reason: "refused", message: why)
    }
  }
}

struct DictationInbox {
  private struct Entry {
    let type: String
    let bytes: Data
  }

  private var entries: [Entry] = []

  mutating func add(_ news: DictationNews) {
    let letter = news.letter
    guard let bytes = try? JSONEncoder().encode(letter) else { return }
    entries.removeAll { $0.type == letter.type }
    entries.append(Entry(type: letter.type, bytes: bytes))
  }

  mutating func take(ofSize size: Int?) -> Data {
    guard let oldest = entries.first else { return Data() }
    if size == oldest.bytes.count { entries.removeFirst() }
    return oldest.bytes
  }
}
