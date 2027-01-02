import AVFoundation
import Speech
import Synchronization

@available(macOS 26, *)
final class DictationSpeech: DictationRecogniser {
  private struct Lanes: Sendable {
    let quick: DictationLane<DictationTranscriber>
    var better: DictationLane<SpeechTranscriber>?

    init(_ language: DictationLanguage) {
      quick = DictationLane(
        DictationTranscriber(
          locale: language.quick, contentHints: [], transcriptionOptions: [.punctuation],
          reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [.audioTimeRange]))
      better = language.better.map {
        DictationLane(
          SpeechTranscriber(
            locale: $0, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange]))
      }
    }

    var modules: [any SpeechModule] { [quick.module] + (better.map { [$0.module] } ?? []) }

    var quickAlone: Lanes {
      var lanes = self
      lanes.better = nil
      return lanes
    }

    func canHear(_ format: AVAudioFormat) async -> Bool {
      for module in modules where await !module.availableCompatibleAudioFormats.contains(format) { return false }
      return true
    }

    func warmUp(_ format: AVAudioFormat) async {
      await quick.warmUp(format)
      await better?.warmUp(format)
    }
  }

  private let language: Task<DictationLanguage?, Never>
  private let lanes = Mutex<Lanes?>(nil)

  init(language: Task<DictationLanguage?, Never>) { self.language = language }

  func prepare(_ fetching: @escaping @Sendable (Double) -> Void) async throws(DictationFailure) {
    guard let language = await language.value, let format = Self.format else { throw .unavailable }
    await Self.releaseLanguages(except: language)
    let both = Lanes(language)
    let request = try? await AssetInventory.assetInstallationRequest(supporting: both.modules)
    if await both.canHear(format) { return lanes.withLock { $0 = both } }
    await Self.download(request, fetching)
    let usable = await both.canHear(format) ? both : both.quickAlone
    guard await usable.canHear(format) else { throw .refused(DictationMessage.notDownloaded) }
    await usable.warmUp(format)
    lanes.withLock { $0 = usable }
  }

  func start(_ tell: @escaping @Sendable (DictationEvent) -> Void) {
    guard let lanes = lanes.withLock({ $0 }) else { return }
    Task(priority: .userInitiated) {
      do {
        try await Self.follow(lanes, tell)
        tell(.recognised)
      } catch {
        tell(.failed(.refused(DictationMessage.stopped)))
      }
    }
  }

  func hear(_ sound: DictationSound) {
    guard let lanes = lanes.withLock({ $0 }), let input = Self.input(sound) else { return }
    lanes.quick.hear(input)
    lanes.better?.hear(input)
  }

  func cut(at moment: Double) {
    guard let lanes = lanes.withLock({ $0 }) else { return }
    Task(priority: .userInitiated) { await lanes.quick.cut(at: moment) }
  }

  func finish() {
    let lanes = lanes.withLock { $0 }
    lanes?.quick.finish()
    lanes?.better?.finish()
  }

  func stop() {
    guard let lanes = lanes.withLock({ $0.take() }) else { return }
    Task(priority: .userInitiated) {
      await lanes.quick.stop()
      await lanes.better?.stop()
    }
  }

  private static func follow(_ lanes: Lanes, _ tell: @escaping @Sendable (DictationEvent) -> Void) async throws {
    guard let better = lanes.better else {
      return try await lanes.quick.follow { tell(.read(reading($0))) }
    }
    try await withThrowingTaskGroup(of: Bool.self) { group in
      group.addTask {
        try await lanes.quick.follow { tell(.read(reading($0))) }
        return false
      }
      group.addTask {
        try await better.follow { tell(.read(.better(part($0.text, $0.range)))) }
        return true
      }
      while let isBetterDone = try await group.next(), !isBetterDone {}
      group.cancelAll()
    }
  }

  private static func reading(_ result: DictationTranscriber.Result) -> DictationReading {
    guard result.isFinal else { return .guess(part(result.text, result.range)) }
    return .quick(
      result.text.runs.map { run in
        part(AttributedString(result.text[run.range]), run.audioTimeRange ?? result.range)
      })
  }

  private static func part(_ text: AttributedString, _ range: CMTimeRange) -> DictationPart {
    DictationPart(text: String(text.characters), start: range.start.seconds, end: range.end.seconds)
  }

  private static func releaseLanguages(except language: DictationLanguage) async {
    let needed = [language.quick, language.better].compactMap { $0?.identifier(.bcp47) }
    for reserved in await AssetInventory.reservedLocales where !needed.contains(reserved.identifier(.bcp47)) {
      await AssetInventory.release(reservedLocale: reserved)
    }
  }

  private static func download(
    _ request: AssetInstallationRequest?, _ fetching: @escaping @Sendable (Double) -> Void
  ) async {
    guard let request else { return }
    let watcher = request.progress.observe(\.fractionCompleted, options: [.initial, .new]) { progress, _ in
      fetching(progress.fractionCompleted)
    }
    defer { watcher.invalidate() }
    try? await request.downloadAndInstall()
  }

  private static var format: AVAudioFormat? {
    AVAudioFormat(
      commonFormat: .pcmFormatInt16, sampleRate: Double(DictationSound.samplesPerSecond), channels: 1,
      interleaved: true)
  }

  private static func input(_ sound: DictationSound) -> AnalyzerInput? {
    let count = AVAudioFrameCount(sound.samples.count)
    guard let format, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count),
      let room = buffer.int16ChannelData
    else { return nil }
    room[0].update(from: sound.samples, count: sound.samples.count)
    buffer.frameLength = count
    return AnalyzerInput(buffer: buffer)
  }
}
