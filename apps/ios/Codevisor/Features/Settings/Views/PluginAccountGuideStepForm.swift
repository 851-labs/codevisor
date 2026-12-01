import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideStepForm: View {
  @Environment(\.openURL) private var openURL
  @Bindable var model: PluginAccountGuideModel
  let index: Int
  let isCheckingCloud: Bool
  let onCheckCloud: () -> Void
  let onNext: () -> Void
  let onClose: () -> Void
  @FocusState private var focusedField: String?

  var body: some View {
    Form {
      if let step {
        Section {
          rows(for: step)
        } footer: {
          footer(for: step)
        }
      }
      if index == model.firstStepIndex, let loadError = model.loadError {
        Section {
          Button("Try Again") { Task { await model.load() } }
        } footer: {
          Text(loadError)
        }
      }
    }
    .navigationTitle(step?.title ?? model.title)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar { toolbar }
    .onAppear { focusedField = fields.first?.key }
  }

  private var step: ServerPluginAccountGuide.Step? {
    model.steps.indices.contains(index) ? model.steps[index] : nil
  }

  private var fields: [ServerConfigField] { step.map(model.fields(in:)) ?? [] }

  private var isCurrent: Bool { index == model.stepIndex }

  private var isCloudStep: Bool { isCurrent && model.isOnCloudSignInStep }

  @ViewBuilder
  private func rows(for step: ServerPluginAccountGuide.Step) -> some View {
    if isCloudStep {
      Button("Check Again", action: onCheckCloud).disabled(isCheckingCloud)
    }
    if let link = step.link, let url = URL(string: link.url) {
      Button(link.title) { openURL(url) }
    }
    ForEach(fields) { field in
      LabeledContent(field.label) {
        PluginAccountGuideFormField(field: field, model: model, isLast: field.key == fields.last?.key)
          .focused($focusedField, equals: field.key)
          .onSubmit(submit)
      }
    }
  }

  @ViewBuilder
  private func footer(for step: ServerPluginAccountGuide.Step) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(isCloudStep ? "\(step.detail) \(cloudSignInNote)" : step.detail)
      if isCurrent, let errorMessage = model.errorMessage {
        Text(errorMessage).foregroundStyle(.red)
      }
    }
    .onChange(of: model.errorMessage) { _, message in
      guard isCurrent, let message else { return }
      AccessibilityNotification.Announcement(message).post()
    }
  }

  @ToolbarContentBuilder
  private var toolbar: some ToolbarContent {
    if index == model.firstStepIndex {
      ToolbarItem(placement: .cancellationAction) {
        Button(role: .close, action: onClose)
      }
    }
    ToolbarItem(placement: .confirmationAction) {
      if model.isSaving {
        ProgressView()
      } else {
        Button(model.isLastStep ? "Connect" : "Next", action: onNext)
          .buttonStyle(.glassProminent)
          .disabled(!isCurrent || !model.canContinue)
      }
    }
  }

  private var cloudSignInNote: String {
    "Sign in on the computer this plugin runs on; setup continues here once it's signed in."
  }

  private func submit() {
    guard let focusedField, let position = fields.firstIndex(where: { $0.key == focusedField }) else { return }
    if fields.indices.contains(position + 1) {
      self.focusedField = fields[position + 1].key
      return
    }
    onNext()
  }
}
