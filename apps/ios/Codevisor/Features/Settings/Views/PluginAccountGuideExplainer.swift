import SwiftUI

struct PluginAccountGuideExplainer: View {
  let symbol: String
  let title: String
  let message: String
  let primaryTitle: String
  var primarySymbol: String?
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
      VStack {
        Button(action: onPrimary) {
          primaryLabel.frame(maxWidth: .infinity)
        }
        .buttonStyle(.glassProminent)
        .controlSize(.large)
        .disabled(!isPrimaryEnabled || isWorking)
        if let secondaryTitle {
          Button(action: onSecondary) {
            Text(secondaryTitle).frame(maxWidth: .infinity, minHeight: 44)
          }
          .buttonStyle(.borderless)
          .controlSize(.large)
        }
      }
      .padding()
    }
  }

  @ViewBuilder
  private var primaryLabel: some View {
    if isWorking {
      ProgressView()
    } else if let primarySymbol {
      HStack {
        Text(primaryTitle)
        Image(systemName: primarySymbol)
      }
      .accessibilityElement(children: .combine)
    } else {
      Text(primaryTitle)
    }
  }
}
