import SwiftUI

public struct FeedUnreadBadge: View {
  private static let diameter: CGFloat = 17
  private static let largest = 99

  let count: Int

  public init(count: Int) {
    self.count = count
  }

  public var body: some View {
    Text(count > Self.largest ? "\(Self.largest)+" : "\(count)")
      .font(.caption2.weight(.bold).monospacedDigit())
      .foregroundStyle(.white)
      .contentTransition(.numericText())
      .padding(.horizontal, 4.5)
      .frame(minWidth: Self.diameter, minHeight: Self.diameter)
      .background(.tint, in: .capsule)
      .fixedSize()
      .accessibilityLabel("\(count) new \(count == 1 ? "post" : "posts")")
  }
}
