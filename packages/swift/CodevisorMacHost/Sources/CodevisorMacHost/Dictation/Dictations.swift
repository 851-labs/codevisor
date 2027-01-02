import Foundation
import Synchronization

final class Dictations: Sendable {
  enum Answer: UInt64 { case no, yes, notKnownYet }

  private enum Language {
    case unknown
    case looking(Task<DictationLanguage?, Never>)
    case known(DictationLanguage?)
  }

  private struct Current {
    let number: UInt64
    let run: DictationRun
    var inbox = DictationInbox()
  }

  private struct Desk {
    var language = Language.unknown
    var current: Current?
  }

  static let shared = Dictations()
  private let desk = Mutex(Desk())

  func isAvailable() -> Answer {
    guard #available(macOS 26, *) else { return .no }
    _ = language()
    return desk.withLock { desk in
      guard case .known(let language) = desk.language else { return .notKnownYet }
      return language == nil ? .no : .yes
    }
  }

  func start(_ number: UInt64) -> Bool {
    guard #available(macOS 26, *), isAvailable() != .no else { return false }
    let recogniser = DictationSpeech(language: language())
    let former = desk.withLock { desk in
      let former = desk.current?.run
      desk.current = Current(
        number: number,
        run: DictationRun(microphone: DictationCapture(), recogniser: recogniser) { [weak self] news in
          self?.tell(news, of: number)
        })
      return former
    }
    former?.cancel()
    return true
  }

  func finish(_ number: UInt64) { desk.withLock { $0.current(number)?.run }?.finish() }

  func cancel(_ number: UInt64) {
    let run = desk.withLock { desk in
      guard let run = desk.current(number)?.run else { return DictationRun?.none }
      desk.current = nil
      return run
    }
    run?.cancel()
  }

  func take(_ number: UInt64, ofSize size: Int?) -> Data {
    desk.withLock { $0.current?.number == number ? $0.current?.inbox.take(ofSize: size) : nil } ?? Data()
  }

  private func tell(_ news: DictationNews, of number: UInt64) {
    desk.withLock { desk in
      guard desk.current?.number == number else { return }
      desk.current?.inbox.add(news)
    }
  }

  @available(macOS 26, *)
  private func language() -> Task<DictationLanguage?, Never> {
    desk.withLock { desk in
      switch desk.language {
      case .looking(let task): return task
      case .known(let language): return Task { language }
      case .unknown:
        let task = Task(priority: .userInitiated) {
          let found = await DictationLanguage.ofPerson()
          self.desk.withLock { $0.language = .known(found) }
          return found
        }
        desk.language = .looking(task)
        return task
      }
    }
  }
}

extension Dictations.Desk {
  fileprivate func current(_ number: UInt64) -> Dictations.Current? { current?.number == number ? current : nil }
}
