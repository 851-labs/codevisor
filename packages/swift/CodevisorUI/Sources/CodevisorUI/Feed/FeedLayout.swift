import SwiftUI

enum FeedLayout {
  static let columnWidth: CGFloat = 600
  static let horizontalPadding: CGFloat = 16
  static let gutter: CGFloat = 10
  static let composeGutter: CGFloat = 12
  #if os(macOS)
    static let avatarSize: CGFloat = 32
    static let composeAvatarSize: CGFloat = 38
    static let rowPadding: CGFloat = 12
    static let mediaHeight: CGFloat = 320
    static let actionIconSize: CGFloat = 13
  #else
    static let avatarSize: CGFloat = 38
    static let composeAvatarSize: CGFloat = 40
    static let rowPadding: CGFloat = 14
    static let mediaHeight: CGFloat = 340
    static let actionIconSize: CGFloat = 16
  #endif
}

extension View {
  func feedColumn() -> some View {
    padding(.horizontal, FeedLayout.horizontalPadding)
      .frame(maxWidth: FeedLayout.columnWidth + FeedLayout.horizontalPadding * 2)
      .frame(maxWidth: .infinity)
  }
}
