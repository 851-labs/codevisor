import SwiftUI

struct FeedActionButton: View {
  private static let slotWidth: CGFloat = 64
  private static let visibleHeight: CGFloat = 20
  private static let glyphInset: CGFloat = 2

  let title: String
  let systemImage: String
  let count: Int
  var tint: Color?
  let action: () -> Void

  var body: some View {
    Button(action: action) { label }
      .modifier(FeedActionTarget())
      .frame(width: Self.slotWidth, height: Self.visibleHeight, alignment: .leading)
      .padding(.leading, -Self.glyphInset)
      .padding(.trailing, Self.glyphInset)
      .accessibilityLabel(title)
      .accessibilityValue(count == 0 ? "" : count.formatted())
  }

  private var label: some View {
    HStack(spacing: 4) {
      Image(systemName: systemImage)
        .font(.system(size: FeedLayout.actionIconSize))
        .contentTransition(.symbolEffect(.replace))
      if count > 0 {
        Text(count, format: .number)
          .font(.subheadline.monospacedDigit())
          .contentTransition(.numericText())
      }
    }
    .foregroundStyle(tint.map(AnyShapeStyle.init) ?? AnyShapeStyle(.secondary))
  }
}

private struct FeedActionTarget: ViewModifier {
  func body(content: Content) -> some View {
    #if os(macOS)
      content
        .buttonStyle(HoverIconButtonStyle(shape: .chip))
        .hoverChipOverflow()
    #else
      content
        .buttonStyle(FeedTouchButtonStyle())
        .padding(.vertical, -FeedTouchButtonStyle.overflow)
    #endif
  }
}

#if os(iOS)
  private struct FeedTouchButtonStyle: ButtonStyle {
    static let overflow: CGFloat = 12

    func makeBody(configuration: Configuration) -> some View {
      configuration.label
        .frame(
          minWidth: Typography.minimumInteractiveTargetSize, minHeight: Typography.minimumInteractiveTargetSize,
          alignment: .leading
        )
        .contentShape(.rect)
        .opacity(configuration.isPressed ? 0.5 : 1)
    }
  }
#endif
