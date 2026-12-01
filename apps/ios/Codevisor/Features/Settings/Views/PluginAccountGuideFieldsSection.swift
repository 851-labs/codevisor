import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideFieldsSection: View {
  let fields: [ServerConfigField]
  let hints: [String]
  let model: PluginAccountGuideModel
  let focusedField: FocusState<String?>.Binding
  let onSubmit: () -> Void

  var body: some View {
    Section {
      ForEach(fields) { field in
        LabeledContent(field.label) {
          PluginAccountGuideFormField(field: field, model: model, isLast: field.key == fields.last?.key)
            .focused(focusedField, equals: field.key)
            .onSubmit(onSubmit)
        }
      }
    } footer: {
      footer
    }
  }

  @ViewBuilder
  private var footer: some View {
    VStack(alignment: .leading) {
      ForEach(hints, id: \.self) { Text($0) }
      if let errorMessage = model.errorMessage {
        Text(errorMessage)
          .foregroundStyle(.red)
          .onAppear { AccessibilityNotification.Announcement(errorMessage).post() }
      }
    }
  }
}
