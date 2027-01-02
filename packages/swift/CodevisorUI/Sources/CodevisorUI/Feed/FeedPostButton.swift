import CodevisorCore
import SwiftUI

struct FeedPostButton: View {
  let draft: FeedDraft
  let post: () -> Void

  var body: some View {
    Button(action: post) {
      Text("Post")
        .opacity(draft.isPosting ? 0 : 1)
        .overlay {
          if draft.isPosting { ProgressView().controlSize(.small).tint(.white).environment(\.colorScheme, .dark) }
        }
    }
    .buttonStyle(FeedPostButtonStyle(isFaded: !draft.canPost && !draft.isPosting))
    .disabled(!draft.canPost)
    .accessibilityLabel("Post")
    .accessibilityValue(draft.isPosting ? "In Progress" : "")
  }
}

private struct FeedPostButtonStyle: ButtonStyle {
  #if os(macOS)
    private static let insets = CGSize(width: 16, height: 7)
  #else
    private static let insets = CGSize(width: 18, height: 8)
  #endif

  let isFaded: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.body.weight(.semibold))
      .foregroundStyle(.white)
      .padding(.horizontal, Self.insets.width)
      .padding(.vertical, Self.insets.height)
      .background(.tint, in: .capsule)
      .contentShape(.capsule)
      .opacity(isFaded ? 0.35 : 1)
      .brightness(configuration.isPressed ? -0.1 : 0)
  }
}
