import SwiftUI

struct FeedEmptyState: View {
  private static let messageWidth: CGFloat = 340

  let compose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      FeedEmptyPreview()
      Text("No Posts Yet")
        .font(.title2.weight(.bold))
        .padding(.top, 12)
      Text("Your agents and bots share what they've finished here, and you can like, reply, or @mention them.")
        .foregroundStyle(.secondary)
        .frame(maxWidth: Self.messageWidth)
        .padding(.top, 8)
      Button(action: compose) {
        Text("New Post")
          .font(.body.weight(.semibold))
          .padding(.horizontal, 10)
      }
      .buttonStyle(.borderedProminent)
      .buttonBorderShape(.capsule)
      .controlSize(.large)
      .padding(.top, 24)
    }
    .multilineTextAlignment(.center)
    .padding(.vertical, 32)
    .frame(maxWidth: .infinity)
    .containerRelativeFrame(.vertical)
  }
}
