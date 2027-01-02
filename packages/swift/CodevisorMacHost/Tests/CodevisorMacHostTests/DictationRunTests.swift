import Foundation
import Synchronization
import Testing

@testable import CodevisorMacHost

struct DictationRunTests {
  @Test func microphoneOpensAfterPermissionAndDownloadAndClosesBeforeTheLastWords() async {
    let bench = Bench()
    var news = bench.news.makeAsyncIterator()
    #expect(await news.next() == .preparing(0.5))
    #expect(bench.took() == ["prepare"])
    bench.recogniser.ready.yield()
    #expect(await bench.opened() == ["start", "open"])
    bench.microphone.say([.min, 0])
    #expect(await news.next() == .listening)
    #expect(await news.next() == .level(1))
    bench.run.finish()
    #expect(await news.next() == .words(settled: "", unsure: "Stop"))
    #expect(bench.took() == ["hear", "close", "finish"])
    bench.recogniser.tell(.recognised)
    #expect(await news.next() == .words(settled: "Stop", unsure: ""))
    #expect(await news.next() == .done)
  }

  @Test func refusedMicrophoneIsNeverOpened() async {
    let bench = Bench(refusal: .microphoneDenied)
    var news = bench.news.makeAsyncIterator()
    #expect(await news.next() == .failed(.microphoneDenied))
    #expect(bench.took() == ["close", "stop"])
  }

  @Test func finishingDuringTheDownloadOpensNothing() async {
    let bench = Bench()
    var news = bench.news.makeAsyncIterator()
    #expect(await news.next() == .preparing(0.5))
    bench.run.finish()
    #expect(await news.next() == .done)
    #expect(bench.took() == ["prepare", "close", "stop"])
  }

  @Test func nothingOfTheSoundIsLostBetweenThePieces() {
    var pieces = DictationPieces()
    let samples = (0..<2000).map { Int16($0) }
    let heard = samples.chunks(of: 512).flatMap { pieces.add($0) }
    #expect(heard.map(\.samples.count) == [800, 800])
    #expect(heard.flatMap(\.samples) + (pieces.rest()?.samples ?? []) == samples)
    #expect(pieces.rest() == nil)
  }

  @Test func inboxKeepsTheNewestWordsAndForgetsOnlyWhatWasTaken() throws {
    var inbox = DictationInbox()
    inbox.add(.words(settled: "", unsure: "Make"))
    inbox.add(.words(settled: "Make", unsure: " it"))
    inbox.add(.failed(.refused("No.")))
    let words = inbox.take(ofSize: nil)
    #expect(inbox.take(ofSize: words.count) == words)
    let read = try JSONSerialization.jsonObject(with: words) as? [String: String]
    #expect(read == ["type": "words", "settled": "Make", "unsure": " it"])
    let end = inbox.take(ofSize: nil)
    let why = try JSONSerialization.jsonObject(with: end) as? [String: String]
    #expect(why == ["type": "failed", "reason": "refused", "message": "No."])
  }
}

private final class Diary: Sendable {
  private let entries = Mutex<[String]>([])

  func write(_ entry: String) { entries.withLock { $0.append(entry) } }

  func take() -> [String] {
    entries.withLock { entries in
      defer { entries = [] }
      return entries
    }
  }
}

private struct Bench {
  let diary = Diary()
  let microphone: Microphone
  let recogniser: Recogniser
  let news: AsyncStream<DictationNews>
  let run: DictationRun

  init(refusal: DictationFailure? = nil) {
    microphone = Microphone(diary: diary, refusal: refusal)
    recogniser = Recogniser(diary: diary)
    let (news, tell) = AsyncStream.makeStream(of: DictationNews.self)
    self.news = news
    run = DictationRun(microphone: microphone, recogniser: recogniser) { tell.yield($0) }
  }

  func took() -> [String] { diary.take() }

  func opened() async -> [String] {
    for await _ in microphone.opened.stream { break }
    return took()
  }
}

private final class Microphone: DictationMicrophone {
  let opened = AsyncStream.makeStream(of: Void.self)
  private let diary: Diary
  private let refusal: DictationFailure?
  private let listener = Mutex<(@Sendable (DictationHeard) -> Void)?>(nil)

  init(diary: Diary, refusal: DictationFailure?) {
    self.diary = diary
    self.refusal = refusal
  }

  func ask() async throws(DictationFailure) { if let refusal { throw refusal } }

  func open(_ hear: @escaping @Sendable (DictationHeard) -> Void) {
    listener.withLock { $0 = hear }
    diary.write("open")
    opened.continuation.yield()
  }

  func close(_ closed: @escaping @Sendable () -> Void) {
    diary.write("close")
    closed()
  }

  func say(_ samples: [Int16]) { listener.withLock { $0 }?(.sound(DictationSound(samples: samples))) }
}

private final class Recogniser: DictationRecogniser {
  let ready: AsyncStream<Void>.Continuation
  private let isReady: AsyncStream<Void>
  private let diary: Diary
  private let listener = Mutex<(@Sendable (DictationEvent) -> Void)?>(nil)

  init(diary: Diary) {
    self.diary = diary
    (isReady, ready) = AsyncStream.makeStream(of: Void.self)
  }

  func prepare(_ fetching: @escaping @Sendable (Double) -> Void) async throws(DictationFailure) {
    diary.write("prepare")
    fetching(0.5)
    for await _ in isReady { return }
  }

  func start(_ tell: @escaping @Sendable (DictationEvent) -> Void) {
    diary.write("start")
    listener.withLock { $0 = tell }
  }

  func hear(_ sound: DictationSound) { diary.write("hear") }

  func cut(at moment: Double) { diary.write("cut") }

  func finish() {
    diary.write("finish")
    tell(.read(.guess(DictationPart(text: "Stop", start: 0, end: 1))))
  }

  func stop() { diary.write("stop") }

  func tell(_ event: DictationEvent) { listener.withLock { $0 }?(event) }
}

extension [Int16] {
  fileprivate func chunks(of size: Int) -> [[Int16]] {
    stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
  }
}
