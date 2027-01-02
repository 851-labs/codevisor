enum DictationEvent: Equatable, Sendable {
  case allowed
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
  case listening(DictationTalk)
  case finishing(DictationWords)
  case over

  mutating func on(_ event: DictationEvent) -> [DictationStep] {
    switch (self, event) {
    case (.over, _): return []
    case (_, .cancel): return end([])
    case (_, .failed(let why)): return end([.failed(why)])
    case (.asking, .allowed): return go(to: .preparing, [.prepare])
    case (.preparing, .fetching(let done)): return [.tell(.preparing(done))]
    case (.preparing, .ready): return go(to: .opening, [.openMicrophone])
    case (.opening, .opened): return go(to: .listening(DictationTalk()), [.tell(.listening)])
    case (.asking, .finish), (.preparing, .finish), (.opening, .finish): return end([.done])
    case (.listening(var talk), .loud(let level)):
      let cut = talk.hear(level).map { [DictationStep.cut($0)] } ?? []
      return go(to: .listening(talk), [.tell(.level(level))] + cut)
    case (.listening(var talk), .read(let reading)):
      let before = talk.words.news
      talk.read(reading)
      return go(to: .listening(talk), Self.tell(talk.words.news, after: before))
    case (.finishing(var words), .read(let reading)):
      let before = words.news
      words.add(reading)
      return go(to: .finishing(words), Self.tell(words.news, after: before))
    case (.listening(let talk), .finish): return go(to: .finishing(talk.words), [.closeMicrophone])
    case (.opening, .recognised), (.listening, .recognised):
      return end([.failed(.refused(DictationMessage.stopped))])
    case (.finishing(var words), .recognised):
      let before = words.news
      words.end()
      return end((words.news == before ? [] : [words.news]) + [.done])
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

  private static func tell(_ news: DictationNews, after before: DictationNews) -> [DictationStep] {
    news == before ? [] : [.tell(news)]
  }
}

enum DictationMessage {
  static let stopped = "This Mac stopped writing down what you say. Try again."
  static let notDownloaded =
    "The language for dictation couldn’t be downloaded. Check the internet connection, then try again."
  static let microphone = "The microphone stopped. Try again."
}
