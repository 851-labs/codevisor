import Foundation
import Testing

@testable import CodevisorUI

@Suite("Sending bar creep")
struct TranscriptSendCreepTests {
  private let sent = Date(timeIntervalSince1970: 1_000)

  private func fill(after seconds: TimeInterval) -> Double {
    TranscriptSendCreep(startedAt: sent).fraction(at: sent.addingTimeInterval(seconds))
  }

  @Test("The bar's fill depends only on how long ago the send began, so a bar drawn late never starts over")
  func fillFollowsTheSendsAge() {
    let fills = stride(from: 0.0, through: 12, by: 1).map(fill)

    #expect(fills.first == TranscriptSendCreep.startFraction)
    #expect(fills.last == TranscriptSendCreep.endFraction)
    #expect(zip(fills, fills.dropFirst()).allSatisfy { $0 < $1 })
    #expect(fill(after: 60) == TranscriptSendCreep.endFraction)
  }

  @Test("A bar drawn partway through creeps for only the time that is left")
  func lateBarCreepsForTheRemainingTime() {
    let creep = TranscriptSendCreep(startedAt: sent)

    #expect(creep.remaining(at: sent.addingTimeInterval(3)) == 9)
    #expect(creep.remaining(at: sent.addingTimeInterval(30)) == 0)
  }
}
