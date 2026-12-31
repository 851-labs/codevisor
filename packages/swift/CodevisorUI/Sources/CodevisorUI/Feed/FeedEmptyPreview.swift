import CodevisorCore
import SwiftUI

struct FeedEmptyPreview: View {
  private static let width: CGFloat = 300

  private static let posts = [
    FeedEmptyPost(mascot: .init(color: "sunny", hat: "none", eyewear: "none"), name: 74, lines: [214, 150]),
    FeedEmptyPost(mascot: .init(color: "mint", hat: "none", eyewear: "none"), name: 56, lines: [184]),
    FeedEmptyPost(mascot: .init(color: "sky", hat: "none", eyewear: "none"), name: 88, lines: [220, 120]),
  ]

  private static let fade = LinearGradient(
    stops: [.init(color: .black, location: 0.25), .init(color: .clear, location: 1)],
    startPoint: .top, endPoint: .bottom
  )

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      ForEach(Self.posts, id: \.mascot.color) { $0 }
    }
    .frame(width: Self.width, alignment: .leading)
    .mask(Self.fade)
    .accessibilityHidden(true)
  }
}

private struct FeedEmptyPost: View {
  let mascot: ServerBotMascot
  let name: CGFloat
  let lines: [CGFloat]

  var body: some View {
    HStack(alignment: .top, spacing: FeedLayout.gutter) {
      BotMascotAvatar(mascot: mascot, size: FeedLayout.avatarSize)
      VStack(alignment: .leading, spacing: 8) {
        bar(width: name, opacity: 0.28)
        ForEach(lines, id: \.self) { bar(width: $0, opacity: 0.13) }
      }
      .padding(.top, 6)
    }
  }

  private func bar(width: CGFloat, opacity: Double) -> some View {
    Capsule()
      .fill(Color.primary.opacity(opacity))
      .frame(width: width, height: 8)
  }
}
