import CodevisorCore
import SwiftUI

struct PluginAccountGuideField: View {
  let field: ServerConfigField
  @Binding var value: ServerConfigFieldValue?
  let focusesOnAppear: Bool
  let onSubmit: () -> Void
  @FocusState private var isFocused: Bool

  var body: some View {
    input
      .textFieldStyle(.roundedBorder)
      .controlSize(.large)
      .labelsHidden()
      .focused($isFocused)
      .onSubmit(onSubmit)
      .onAppear { isFocused = focusesOnAppear }
  }

  @ViewBuilder
  private var input: some View {
    if field.isSecret {
      SecureField(field.label, text: text, prompt: prompt)
    } else {
      TextField(field.label, text: text, prompt: prompt)
    }
  }

  private var prompt: Text { Text(field.placeholder ?? field.label) }

  private var text: Binding<String> {
    Binding(
      get: { value?.text ?? "" },
      set: { value = $0.isEmpty ? nil : .string($0) }
    )
  }
}
