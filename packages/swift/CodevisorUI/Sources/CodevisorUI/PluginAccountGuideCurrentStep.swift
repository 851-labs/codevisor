import CodevisorCore
import SwiftUI

struct PluginAccountGuideCurrentStep: View {
  let step: ServerPluginAccountGuide.Step
  let note: String?
  @Bindable var model: PluginAccountGuideModel
  let onSubmit: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(step.detail)
        .font(.callout)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      if let note {
        Label(note, systemImage: "laptopcomputer")
          .font(.callout)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      ForEach(Array(model.fields(in: step).enumerated()), id: \.element.id) { index, field in
        PluginAccountGuideField(field: field, model: model, focusesOnAppear: index == 0, onSubmit: onSubmit)
      }
      if let errorMessage = model.errorMessage {
        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
          .font(.callout)
          .foregroundStyle(.red)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityLabel("Error: \(errorMessage)")
      }
    }
    .onChange(of: model.errorMessage) { _, message in
      guard let message else { return }
      AccessibilityNotification.Announcement(message).post()
    }
  }
}
