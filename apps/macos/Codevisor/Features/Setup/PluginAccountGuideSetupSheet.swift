import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideSetupSheet: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Bindable var model: PluginAccountGuideModel
  let onSaved: () async -> Void

  var body: some View {
    VStack(spacing: 18) {
      PluginSheetHeader(
        title: model.title, subtitle: model.isFirstStep ? model.summary : nil, pairsWithCodevisor: false
      ) {
        PluginAccountGuideIcon(model: model, side: PluginSheetLayout.iconSide)
      }
      PluginAccountGuideStepList(model: model, onSubmit: primaryAction)
        .padding(.horizontal, 28)
      if let loadError = model.loadError {
        PluginAccountGuideLoadError(message: loadError) { Task { await model.load() } }
      }
      PluginAccountGuidePrimaryButton(model: model, action: primaryAction)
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
  }

  private func primaryAction() {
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
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      label.frame(maxWidth: .infinity)
    }
    .buttonStyle(.borderedProminent)
    .controlSize(.large)
    .keyboardShortcut(.defaultAction)
    .disabled(!model.canContinue)
  }

  @ViewBuilder
  private var label: some View {
    if model.isSaving {
      ProgressView().controlSize(.small)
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
      Button("Try Again", action: onRetry)
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 28)
  }
}
