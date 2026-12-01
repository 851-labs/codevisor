import SwiftUI

struct PluginAccountGuideLoadError: View {
  let message: String
  let onRetry: () -> Void

  var body: some View {
    VStack(spacing: 10) {
      Label(message, systemImage: "exclamationmark.triangle.fill")
        .font(.callout)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
      Button("Try Again", action: onRetry)
    }
    .frame(maxWidth: .infinity)
  }
}
