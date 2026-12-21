import SwiftUI

public struct ComposerAccessoryLabel<Icon: View>: View {
  private let title: Text
  private let icon: Icon

  public init(_ title: Text, @ViewBuilder icon: () -> Icon) {
    self.title = title
    self.icon = icon()
  }

  public var body: some View {
    HStack(spacing: 4) {
      icon.frame(width: 18)
      title
        .lineLimit(1)
        .foregroundStyle(.primary)
    }
    #if os(macOS)
      .font(.system(size: 12))
    #else
      .font(.system(size: 13, weight: .medium))
    #endif
  }
}
