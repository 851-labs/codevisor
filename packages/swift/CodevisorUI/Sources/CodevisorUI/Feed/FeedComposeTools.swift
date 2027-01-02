import SwiftUI

struct FeedComposeTools: View {
  let editor: FeedEditor

  var body: some View {
    Group {
      FeedMediaPicker(draft: editor.draft)
      Button("Mention an Agent", systemImage: "at", action: editor.startMention)
        .help("Mention an Agent")
        .disabled(editor.draft.isPosting)
    }
    .buttonStyle(FeedComposeToolStyle())
  }
}

private struct FeedComposeToolStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    FeedComposeToolLabel(configuration: configuration)
  }
}

private struct FeedComposeToolLabel: View {
  #if os(macOS)
    private static let side: CGFloat = 32
    private static let font = Font.system(size: 16)
  #else
    private static let side: CGFloat = 44
    private static let font = Font.system(size: 20)
  #endif

  let configuration: ButtonStyleConfiguration
  @Environment(\.isEnabled) private var isEnabled
  @State private var isHovered = false

  var body: some View {
    configuration.label
      .labelStyle(.iconOnly)
      .font(Self.font)
      .foregroundStyle(.tint)
      .frame(width: Self.side, height: Self.side)
      .background(.tint.opacity(isHovered && isEnabled ? 0.14 : 0), in: .circle)
      .contentShape(.circle)
      .opacity(opacity)
      .onHover { isHovered = $0 }
  }

  private var opacity: Double {
    guard isEnabled else { return 0.4 }
    return configuration.isPressed ? 0.6 : 1
  }
}
