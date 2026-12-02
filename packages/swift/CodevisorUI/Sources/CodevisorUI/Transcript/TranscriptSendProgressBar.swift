import SwiftUI

struct TranscriptSendProgressBar: View {
  private static let size = CGSize(width: 48, height: 4)
  private static let gapBelowBubble: CGFloat = 3

  @Environment(\.userBubbleStyle) private var style
  @State private var share: Double
  private let creep: TranscriptSendCreep

  init(sendingSince: Date?) {
    creep = TranscriptSendCreep(startedAt: sendingSince ?? Date())
    _share = State(initialValue: creep.share(at: Date()))
  }

  private var progressFill: Color {
    style == .accent ? style.fill : .secondary
  }

  var body: some View {
    Capsule()
      .fill(Color.secondary.opacity(0.25))
      .overlay(alignment: .leading) {
        TranscriptSendProgressFill(share: share, trackWidth: Self.size.width, color: progressFill)
      }
      .frame(width: Self.size.width, height: Self.size.height)
      .padding(.top, Self.gapBelowBubble)
      .onAppear {
        withAnimation(.linear(duration: creep.remaining(at: Date()))) { share = 1 }
      }
      .accessibilityElement()
      .accessibilityLabel("Sending")
  }
}

private struct TranscriptSendProgressFill: View, Animatable {
  var share: Double
  let trackWidth: CGFloat
  let color: Color

  nonisolated var animatableData: Double {
    get { share }
    set { share = newValue }
  }

  var body: some View {
    Capsule()
      .fill(color)
      .frame(width: trackWidth * TranscriptSendCreep.fraction(atShare: share))
  }
}
