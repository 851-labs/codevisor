import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideSection: View {
  let step: ServerPluginAccountGuide.Step
  let isCloudStep: Bool
  let model: PluginAccountGuideModel
  let isCheckingCloud: Bool
  let showsError: Bool
  let focusedField: FocusState<String?>.Binding
  let onCheckCloud: () -> Void
  let onOpen: (URL) -> Void
  let onSubmit: () -> Void

  var body: some View {
    Section {
      if isCloudStep { cloudRows }
      if let link = step.link, let url = URL(string: link.url) {
        Button(link.title) { onOpen(url) }
          .disabled(model.guide == nil)
      }
      ForEach(model.fields(in: step)) { field in
        LabeledContent(field.label) {
          PluginAccountGuideFormField(field: field, model: model, isLast: false)
            .focused(focusedField, equals: field.key)
            .onSubmit(onSubmit)
        }
      }
    } header: {
      Text(step.title)
    } footer: {
      footer
    }
    .id(sectionID)
  }

  private var sectionID: String { isCloudStep ? "cloud-\(model.needsCloudSignIn)" : errorAnchor }

  private var errorAnchor: String { "error-\(model.steps.firstIndex { $0.id == step.id } ?? 0)" }

  @ViewBuilder
  private var cloudRows: some View {
    if model.needsCloudSignIn {
      LabeledContent("Codevisor Cloud", value: "Not signed in")
      Button("Check Again", action: onCheckCloud).disabled(isCheckingCloud)
    } else {
      LabeledContent("Codevisor Cloud", value: "Signed In")
    }
  }

  @ViewBuilder
  private var footer: some View {
    if showsError, let errorMessage = model.errorMessage {
      VStack(alignment: .leading) {
        Text(step.detail)
        Text(errorMessage).foregroundStyle(.red)
      }
      .onAppear { AccessibilityNotification.Announcement(errorMessage).post() }
    } else if isCloudStep, model.needsCloudSignIn {
      Text("\(step.detail) Sign in on the computer this plugin runs on; this checks itself off once it's signed in.")
    } else {
      Text(step.detail)
    }
  }
}
