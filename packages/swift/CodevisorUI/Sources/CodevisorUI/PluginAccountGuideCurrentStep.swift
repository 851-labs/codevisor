import CodevisorCore
import SwiftUI

public struct PluginAccountGuideCurrentStep: View {
  let step: ServerPluginAccountGuide.Step
  let note: String?
  @Bindable var model: PluginAccountGuideModel
  let onSubmit: () -> Void

  public init(
    step: ServerPluginAccountGuide.Step, note: String?, model: PluginAccountGuideModel, onSubmit: @escaping () -> Void
  ) {
    self.step = step
    self.note = note
    self.model = model
    self.onSubmit = onSubmit
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: PluginAccountGuideMetrics.detailSpacing) {
      Text(step.detail)
        .font(PluginAccountGuideMetrics.detailFont)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      if let note {
        Label(note, systemImage: "laptopcomputer")
          .font(PluginAccountGuideMetrics.noteFont)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      ForEach(Array(model.fields(in: step).enumerated()), id: \.element.id) { index, field in
        PluginAccountGuideField(field: field, model: model, focusesOnAppear: index == 0, onSubmit: onSubmit)
          .padding(
            .top, index == 0 ? PluginAccountGuideMetrics.fieldSpacing - PluginAccountGuideMetrics.detailSpacing : 0)
      }
      if let errorMessage = model.errorMessage {
        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
          .font(PluginAccountGuideMetrics.errorFont)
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
