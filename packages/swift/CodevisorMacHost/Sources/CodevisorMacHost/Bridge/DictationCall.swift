import Foundation

enum DictationCall: UInt64 {
  case available = 310
  case start, finish, cancel, take

  func answer(_ number: UInt64, _ output: UnsafeMutableRawBufferPointer) -> UInt64 {
    let dictations = Dictations.shared
    switch self {
    case .available: return dictations.isAvailable().rawValue
    case .start: return dictations.start(number) ? 1 : 0
    case .finish:
      dictations.finish(number)
      return 1
    case .cancel:
      dictations.cancel(number)
      return 1
    case .take: return output.hand(dictations.take(number, ofSize: output.isEmpty ? nil : output.count))
    }
  }
}
