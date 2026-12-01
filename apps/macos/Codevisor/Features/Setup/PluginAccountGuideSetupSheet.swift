import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideSetupSheet: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Bindable var model: PluginAccountGuideModel
  let onSaved: () async -> Void
  @State private var showsCloudSignIn = false

  var body: some View {
    VStack(spacing: 18) {
      PluginSheetHeader(
        title: model.title, subtitle: nil, pairsWithCodevisor: false
      ) {
        PluginAccountGuideIcon(model: model, side: PluginSheetLayout.iconSide)
      }
      PluginAccountGuideStepList(model: model, onSubmit: primaryAction)
        .padding(.horizontal, 28)
      if let loadError = model.loadError {
        PluginAccountGuideLoadError(message: loadError) { Task { await model.load() } }
      }
      PluginAccountGuidePrimaryButton(model: model, cloud: environment.cloud, action: primaryAction)
        .cloudSignInMenu(isPresented: $showsCloudSignIn, cloud: environment.cloud)
        .padding(.horizontal, 28)
    }
    .padding(.top, 32)
    .padding(.bottom, 24)
    .frame(width: PluginSheetLayout.width)
    .overlay(alignment: .topTrailing) {
      PluginSheetCornerButton.close { dismiss() }.padding(12)
    }
    .overlay(alignment: .topLeading) {
      if !model.isFirstStep {
        PluginSheetCornerButton.back { model.goBack() }
          .padding(12)
          .disabled(model.isSaving)
      }
    }
    .animation(.snappy(duration: 0.2), value: model.stepIndex)
    .task { await model.load() }
    .task(id: environment.cloud.state.isSignedIn) { await reloadAfterCloudSignIn() }
  }

  private func reloadAfterCloudSignIn() async {
    guard environment.cloud.state.isSignedIn else { return }
    for _ in 0..<cloudConnectAttempts where model.needsCloudSignIn {
      await model.load()
      guard model.needsCloudSignIn else { return }
      try? await Task.sleep(for: .seconds(1))
    }
  }

  private let cloudConnectAttempts = 10

  private func signInToCloud() {
    guard environment.cloud.state.isSignedIn else {
      showsCloudSignIn = true
      return
    }
    Task { await model.load() }
  }

  private func primaryAction() {
    if model.isOnCloudSignInStep {
      signInToCloud()
      return
    }
    guard model.canContinue else { return }

    if let link = model.currentStep?.link, let url = URL(string: link.url) {
      openURL(url)
      model.goForward()
      return
    }
    guard model.isLastStep else {
      model.goForward()
      return
    }
    Task {
      guard await model.save() != nil else { return }

      await onSaved()
      dismiss()
    }
  }
}

private struct PluginAccountGuidePrimaryButton: View {
  let model: PluginAccountGuideModel
  let cloud: CloudAccountController
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      label.frame(maxWidth: .infinity)
    }
    .buttonStyle(.borderedProminent)
    .controlSize(.large)
    .keyboardShortcut(.defaultAction)
    .disabled(!isEnabled)
  }

  private var isEnabled: Bool {
    model.isOnCloudSignInStep ? !cloud.isCloudSigningIn : model.canContinue
  }

  @ViewBuilder
  private var label: some View {
    if model.isSaving || (model.isOnCloudSignInStep && cloud.isCloudSigningIn) {
      ProgressView().controlSize(.small)
    } else if model.isOnCloudSignInStep {
      Text(cloud.state.isSignedIn ? "Try Again" : "Sign In")
    } else if let link = model.currentStep?.link {
      Label(link.title, systemImage: "arrow.up.forward")
        .labelStyle(PluginAccountGuideTrailingIconLabelStyle())
    } else {
      Text(model.isLastStep ? "Connect" : "Continue")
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

private struct PluginAccountGuideLoadError: View {
  let message: String
  let onRetry: () -> Void

  var body: some View {
    VStack(spacing: 10) {
      Text(message)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
      Button("Try Again", action: onRetry)
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 28)
  }
}
