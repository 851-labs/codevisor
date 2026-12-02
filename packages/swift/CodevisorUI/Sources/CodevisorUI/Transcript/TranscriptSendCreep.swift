import SwiftUI

struct TranscriptSendCreep {
  static let duration: TimeInterval = 12
  static let startFraction = 0.12
  static let endFraction = 0.9

  let startedAt: Date

  func share(at now: Date) -> Double {
    min(1, max(0, now.timeIntervalSince(startedAt) / Self.duration))
  }

  func remaining(at now: Date) -> TimeInterval {
    Self.duration * (1 - share(at: now))
  }

  func fraction(at now: Date) -> Double {
    Self.fraction(atShare: share(at: now))
  }

  static func fraction(atShare share: Double) -> Double {
    startFraction + (endFraction - startFraction) * UnitCurve.easeOut.value(at: share)
  }
}
