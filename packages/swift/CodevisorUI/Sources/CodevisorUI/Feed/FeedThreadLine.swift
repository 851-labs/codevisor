import SwiftUI

struct FeedThreadLine: View {
  var body: some View {
    Capsule()
      .fill(Color.separatorColor)
      .frame(width: 2)
      .frame(maxHeight: .infinity)
      .padding(.bottom, 4)
      .accessibilityHidden(true)
  }
}
