import SwiftUI

struct PluginAccountGuideExplainer: View {
  let symbol: String
  let title: String
  let message: String
  let primaryTitle: String
  let isPrimaryEnabled: Bool
  let isWorking: Bool
  let secondaryTitle: String?
  let onPrimary: () -> Void
  let onSecondary: () -> Void

  var body: some View {
    ContentUnavailableView {
      Label(title, systemImage: symbol)
    } description: {
      Text(message)
    }
    .safeAreaInset(edge: .bottom) {
      VStack(spacing: 8) {
        Button(action: onPrimary) {
          if isWorking {
            ProgressView().frame(maxWidth: .infinity)
          } else {
            Text(primaryTitle).frame(maxWidth: .infinity)
          }
        }
        .buttonStyle(.glassProminent)
        .controlSize(.large)
        .disabled(!isPrimaryEnabled || isWorking)
        if let secondaryTitle {
          Button(secondaryTitle, action: onSecondary)
            .controlSize(.large)
        }
      }
      .padding()
    }
  }
}
