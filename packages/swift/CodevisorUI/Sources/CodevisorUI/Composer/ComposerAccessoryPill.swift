import SwiftUI

public struct ComposerAccessoryPill<Icon: View>: View {
  private let title: Text
  private let id: ComposerGlassElement
  private let namespace: Namespace.ID?
  private let action: (() -> Void)?
  private let icon: Icon

  public init(
    _ title: Text, id: ComposerGlassElement, in namespace: Namespace.ID?,
    action: (() -> Void)? = nil, @ViewBuilder icon: () -> Icon
  ) {
    self.title = title
    self.id = id
    self.namespace = namespace
    self.action = action
    self.icon = icon()
  }

  public var body: some View {
    Group {
      if let action {
        Button(action: action) { label }
          .buttonStyle(.plain)
          #if os(macOS)
            .contentShape(.focusEffect, Capsule())
          #endif
      } else {
        label
      }
    }
    .composerGlassSurface(
      shape: Capsule(), id: id, in: namespace,
      transition: action == nil ? .identity : .matchedGeometry,
      interactive: action != nil
    )
  }

  private var label: some View {
    HStack(spacing: 4) {
      icon
        .foregroundStyle(.secondary)
        .tint(.secondary)
        .frame(width: 18)
      title
        .foregroundStyle(.primary)
        .lineLimit(1)
    }
    .font(titleFont)
    .padding(.leading, leadingInset)
    .padding(.trailing, leadingInset + 4)
    .frame(height: namespace == nil ? 32 : ComposerAccessoryRow.height)
    .contentShape(Capsule())
  }

  #if os(macOS)
    private let titleFont = Font.callout
    private let leadingInset: CGFloat = 6
  #else
    private let titleFont = Font.footnote.weight(.medium)
    private let leadingInset: CGFloat = 12
  #endif
}
