import SwiftUI

#if os(macOS)
  public struct PluginSheetCornerButton: View {
    private let symbol: String
    private let label: String
    private let shortcut: KeyboardShortcut?
    private let action: () -> Void

    public static func close(_ action: @escaping () -> Void) -> PluginSheetCornerButton {
      PluginSheetCornerButton(symbol: "xmark", label: "Close", shortcut: .cancelAction, action: action)
    }

    public static func back(_ action: @escaping () -> Void) -> PluginSheetCornerButton {
      PluginSheetCornerButton(symbol: "chevron.left", label: "Back", shortcut: nil, action: action)
    }

    public var body: some View {
      Button(action: action) {
        Image(systemName: symbol)
          .font(.system(size: 11, weight: .bold))
          .foregroundStyle(.secondary)
          .frame(width: 24, height: 24)
          .background(.quaternary, in: Circle())
          .contentShape(Circle())
      }
      .buttonStyle(.plain)
      .keyboardShortcut(shortcut)
      .accessibilityLabel(label)
      .help(label)
    }
  }
#endif
