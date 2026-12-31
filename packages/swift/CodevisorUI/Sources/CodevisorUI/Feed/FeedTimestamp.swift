import CodevisorCore
import SwiftUI

struct FeedTimestamp: View {
  let date: String

  var body: some View {
    if let date = ServerTimestamp.date(from: date) {
      TimelineView(.everyMinute) { context in
        Text(Self.age(of: date, at: max(context.date, .now)))
      }
      .help(date.formatted(date: .long, time: .shortened))
    }
  }

  static func age(of date: Date, at now: Date, calendar: Calendar = .current) -> String {
    let seconds = max(0, now.timeIntervalSince(date))
    if seconds < 60 { return "now" }
    if seconds < 3_600 { return "\(Int(seconds / 60))m" }
    if seconds < 86_400 { return "\(Int(seconds / 3_600))h" }
    if seconds < 604_800 { return "\(Int(seconds / 86_400))d" }

    let day = Date.FormatStyle().month(.abbreviated).day()
    let isThisYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
    return date.formatted(isThisYear ? day : day.year())
  }
}
