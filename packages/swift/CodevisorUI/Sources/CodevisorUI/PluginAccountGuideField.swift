import CodevisorCore
import SwiftUI

struct PluginAccountGuideField: View {
  let field: ServerConfigField
  let model: PluginAccountGuideModel
  let focusesOnAppear: Bool
  let onSubmit: () -> Void
  @FocusState private var isFocused: Bool

  var body: some View {
    input
      .labelsHidden()
      .accessibilityLabel(field.label)
      .focused($isFocused)
      .onSubmit(onSubmit)
      .onAppear { isFocused = focusesOnAppear }
      .modifier(PluginAccountGuideFieldStyle(field: field, isLastStep: model.isLastStep))
  }

  @ViewBuilder
  private var input: some View {
    if field.isSecret {
      SecureField(field.label, text: text, prompt: prompt)
        .pluginSecretEntry()
    } else {
      TextField(field.label, text: text, prompt: prompt)
    }
  }

  private var prompt: Text { Text(field.placeholder ?? field.label) }

  private var text: Binding<String> {
    Binding(
      get: { model.value(for: field.key)?.text ?? "" },
      set: { model.setValue($0.isEmpty ? nil : .string($0), for: field.key) }
    )
  }
}
