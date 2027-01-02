import AVFoundation
import Speech

@available(macOS 26, *)
final class DictationLane<Module: SpeechModule>: Sendable {
  let module: Module
  private let analyzer: SpeechAnalyzer
  private let sound: AsyncStream<AnalyzerInput>
  private let feed: AsyncStream<AnalyzerInput>.Continuation

  init(_ module: Module) {
    self.module = module
    analyzer = SpeechAnalyzer(
      modules: [module], options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .lingering))
    (sound, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
  }

  func warmUp(_ format: AVAudioFormat) async { try? await analyzer.prepareToAnalyze(in: format) }

  func hear(_ input: AnalyzerInput) { feed.yield(input) }

  func finish() { feed.finish() }

  func cut(at moment: Double) async {
    try? await analyzer.finalize(through: CMTime(seconds: moment, preferredTimescale: 1000))
  }

  func stop() async {
    feed.finish()
    await analyzer.cancelAndFinishNow()
  }

  func follow(_ tell: @escaping @Sendable (Module.Result) -> Void) async throws {
    async let analysis: Void = analyse()
    for try await result in module.results { tell(result) }
    try await analysis
  }

  private func analyse() async throws {
    _ = try await analyzer.analyzeSequence(sound)
    try await analyzer.finalizeAndFinishThroughEndOfInput()
  }
}
