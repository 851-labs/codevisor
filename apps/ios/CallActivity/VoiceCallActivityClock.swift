import SwiftUI

struct VoiceCallActivityClock: View {
  private static let width: CGFloat = 48

  let liveSince: Date?
  let alignment: Alignment

  var body: some View {
    if let liveSince {
      Text(liveSince, style: .timer)
        .monospacedDigit()
        .multilineTextAlignment(alignment == .trailing ? .trailing : .leading)
        .frame(width: Self.width, alignment: alignment)
    } else {
      Image(systemName: "ellipsis")
        .accessibilityLabel("Connecting")
    }
  }
}
