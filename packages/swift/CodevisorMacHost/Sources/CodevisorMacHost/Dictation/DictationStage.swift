enum DictationEvent: Equatable, Sendable {
  case allowed(Bool)
  case fetching(Double)
  case ready
  case opened
  case loud(Double)
  case read(DictationReading)
  case recognised
  case failed(DictationFailure)
  case finish
  case cancel
}

enum DictationStep: Equatable, Sendable {
  case prepare
  case openMicrophone
  case cut(Double)
  case closeMicrophone
  case stop
  case tell(DictationNews)
}

enum DictationStage: Equatable, Sendable {
  case asking
  case preparing
  case opening
  case listening(DictationWords)
  case finishing(DictationWords)
  case over

  mutating func on(_ event: DictationEvent) -> [DictationStep] {
    switch (self, event) {
    case (.over, _): return []
    case (_, .cancel): return end([])
    case (_, .failed(let why)): return end([.failed(why)])
    case (.asking, .allowed(false)): return end([.failed(.microphoneDenied)])
    case (.asking, .allowed(true)): return go(to: .preparing, [.prepare])
    case (.preparing, .fetching(let done)): return [.tell(.preparing(done))]
    case (.preparing, .ready): return go(to: .opening, [.openMicrophone])
    case (.opening, .opened): return go(to: .listening(DictationWords()), [.tell(.listening)])
    case (.asking, .finish), (.preparing, .finish), (.opening, .finish): return end([.done])
    case (.listening, .loud(let level)): return [.tell(.level(level))]
    case (.listening(let words), .read(let reading)):
      let (after, steps) = Self.read(reading, into: words)
      return go(to: .listening(after), steps)
    case (.finishing(let words), .read(let reading)):
      let (after, steps) = Self.read(reading, into: words)
      return go(to: .finishing(after), steps)
    case (.listening(let words), .finish): return go(to: .finishing(words), [.closeMicrophone])
    case (.opening, .recognised), (.listening, .recognised):
      return end([.failed(.refused(DictationMessage.stopped))])
    case (.finishing(let words), .recognised):
      var whole = words
      whole.end()
      return end(whole.news == words.news ? [.done] : [whole.news, .done])
    default: return []
    }
  }

  private mutating func go(to next: DictationStage, _ steps: [DictationStep]) -> [DictationStep] {
    self = next
    return steps
  }

  private mutating func end(_ news: [DictationNews]) -> [DictationStep] {
    go(to: .over, [.stop] + news.map { .tell($0) })
  }

  private static func read(
    _ reading: DictationReading, into words: DictationWords
  ) -> (DictationWords, [DictationStep]) {
    var after = words
    after.add(reading)
    let told: [DictationStep] = after.news == words.news ? [] : [.tell(after.news)]
    guard case .better(let part) = reading, after.isCutNeeded else { return (after, told) }
    return (after, told + [.cut(part.end)])
  }
}

enum DictationMessage {
  static let stopped = "This Mac stopped writing down what you say. Try again."
  static let notDownloaded =
    "The language for dictation couldn’t be downloaded. Check the internet connection, then try again."
  static let microphone = "The microphone stopped. Try again."
}
