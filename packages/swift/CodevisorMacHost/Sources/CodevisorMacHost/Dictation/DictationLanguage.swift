import Foundation
import Speech

struct DictationLanguage: Equatable, Sendable {
  let quick: Locale
  let better: Locale?

  @available(macOS 26, *)
  static func ofPerson(_ preferred: [String] = Locale.preferredLanguages) async -> DictationLanguage? {
    for language in preferred.map(Locale.init(identifier:)) {
      guard let quick = await DictationTranscriber.supportedLocale(equivalentTo: language) else { continue }
      return DictationLanguage(quick: quick, better: await betterLocale(for: language))
    }
    return nil
  }

  @available(macOS 26, *)
  private static func betterLocale(for language: Locale) async -> Locale? {
    guard SpeechTranscriber.isAvailable else { return nil }
    return await SpeechTranscriber.supportedLocale(equivalentTo: language)
  }
}
