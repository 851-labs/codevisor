import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideFieldSection: View {
  let field: ServerConfigField
  let hint: String?
  let showsError: Bool
  let isLast: Bool
  let model: PluginAccountGuideModel
  let focusedField: FocusState<String?>.Binding
  let onSubmit: () -> Void

  var body: some View {
    Section {
      PluginAccountGuideFormField(field: field, model: model, isLast: isLast)
        .focused(focusedField, equals: field.key)
        .onSubmit(onSubmit)
    } header: {
      Text(field.label)
    } footer: {
      footer
    }
  }

  @ViewBuilder
  private var footer: some View {
    VStack(alignment: .leading) {
      if let hint { Text(hint) }
      if showsError, let errorMessage = model.errorMessage {
        Text(errorMessage)
          .foregroundStyle(.red)
          .onAppear { AccessibilityNotification.Announcement(errorMessage).post() }
      }
    }
  }
}
