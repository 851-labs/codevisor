import CodevisorUI
import SwiftUI

struct PluginAccountGuidePrimaryButton: View {
  let model: PluginAccountGuideModel
  let isCheckingCloud: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      label
    }
    .buttonStyle(
      OnboardingFilledButtonStyle(background: background, foreground: .white, showsProgress: isWorking)
    )
    .disabled(!isEnabled)
    .padding(.horizontal, 20)
    .padding(.top, 8)
    .padding(.bottom, 12)
    .background(Color(.systemGroupedBackground))
  }

  private var isWorking: Bool { model.isSaving || isCheckingCloud }

  private var isEnabled: Bool {
    guard !isWorking else { return false }
    return model.isOnCloudSignInStep || model.canContinue
  }

  private var background: Color { isEnabled || isWorking ? .accentColor : Color(.systemGray4) }

  @ViewBuilder
  private var label: some View {
    switch model.primaryAction {
    case .signInToCloud:
      Text("Check Again")
    case let .openLink(title, _):
      Label(title, systemImage: "arrow.up.forward")
        .labelStyle(PluginAccountGuideTrailingIconLabelStyle())
        .accessibilityHint("Opens in Safari")
    case .next:
      Text("Continue")
    case .connect:
      Text(model.isSaving ? "Connecting" : "Connect")
    }
  }
}

private struct PluginAccountGuideTrailingIconLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 6) {
      configuration.title
      configuration.icon.imageScale(.small)
    }
  }
}
