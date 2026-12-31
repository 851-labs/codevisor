import SwiftUI

public struct FeedUnreadDot: View {
  public init() {}

  public var body: some View {
    Circle()
      .fill(.tint)
      .frame(width: 7, height: 7)
      .accessibilityLabel("New posts")
  }
}
