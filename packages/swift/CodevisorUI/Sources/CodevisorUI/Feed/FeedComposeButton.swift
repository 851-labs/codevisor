import SwiftUI

struct FeedComposeButton: ViewModifier {
  let title: String
  let systemImage: String
  let compose: () -> Void

  func body(content: Content) -> some View {
    #if os(macOS)
      content
        .contentMargins(.bottom, 64, for: .scrollContent)
        .overlay(alignment: .bottomTrailing) {
          button
            .labelStyle(.iconOnly)
            .font(.title2)
            .controlSize(.extraLarge)
            .buttonBorderShape(.circle)
            .help(title)
            .padding(20)
        }
    #else
      content
        .toolbar {
          ToolbarSpacer(.flexible, placement: .bottomBar)
          ToolbarItem(placement: .bottomBar) { button.tint(.accentColor) }
        }
    #endif
  }

  private var button: some View {
    Button(title, systemImage: systemImage, action: compose)
      .buttonStyle(.glassProminent)
  }
}
