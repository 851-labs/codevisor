import SwiftUI

struct FeedNewDivider: View {
  var body: some View {
    HStack(spacing: 10) {
      line
      Text("New")
        .font(.caption.weight(.semibold))
        .foregroundStyle(.tint)
      line
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("New posts above")
  }

  private var line: some View {
    Capsule()
      .fill(.tint.opacity(0.45))
      .frame(height: 1)
  }
}
