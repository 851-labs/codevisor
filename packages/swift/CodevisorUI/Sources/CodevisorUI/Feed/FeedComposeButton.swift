import SwiftUI

struct FeedComposeButton: ViewModifier {
  let title: String
  let systemImage: String
  var isShown = true
  let compose: () -> Void

  func body(content: Content) -> some View {
    #if os(macOS)
      content
        .contentMargins(.bottom, 64, for: .scrollContent)
        .overlay(alignment: .bottomTrailing) {
          if isShown {
            button
              .labelStyle(.iconOnly)
              .font(.title2)
              .controlSize(.extraLarge)
              .buttonBorderShape(.circle)
              .help(title)
              .padding(20)
          }
        }
    #else
      content
        .toolbar {
          if isShown {
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) { button.tint(.accentColor) }
          }
        }
    #endif
  }

  private var button: some View {
    Button(title, systemImage: systemImage, action: compose)
      .buttonStyle(.glassProminent)
  }
}
