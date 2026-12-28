import SwiftUI

public struct ComposerAccessoryLabel<Icon: View>: View {
  public enum Style {
    case action
    case status

    var font: Font {
      #if os(macOS)
        self == .status ? .callout : .system(size: 12)
      #else
        self == .status ? .subheadline : .system(size: 13, weight: .medium)
      #endif
    }
  }

  private let style: Style
  private let title: Text
  private let icon: Icon

  public init(_ title: Text, style: Style = .action, @ViewBuilder icon: () -> Icon) {
    self.style = style
    self.title = title
    self.icon = icon()
  }

  public var body: some View {
    HStack(spacing: 4) {
      icon.frame(width: 18)
      title
        .lineLimit(1)
        .foregroundStyle(style == .status ? .secondary : .primary)
    }
    .font(style.font)
  }
}
