import SwiftUI

struct FeedWaitingPosts: View {
  let count: Int
  let show: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    ZStack {
      if count > 0 {
        Button(action: show) {
          Label("\(count) new \(count == 1 ? "post" : "posts")", systemImage: "arrow.up")
            .font(.subheadline.weight(.medium))
        }
        .buttonStyle(.glassProminent)
        .buttonBorderShape(.capsule)
        .padding(.top, 10)
        .transition(Motion.pop(reduceMotion: reduceMotion))
      }
    }
    .animation(Motion.quick(reduceMotion: reduceMotion), value: count > 0)
  }
}
