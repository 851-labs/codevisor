import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideFormField: View {
  let field: ServerConfigField
  let model: PluginAccountGuideModel
  let isLast: Bool

  var body: some View {
    input
      .keyboardType(keyboard)
      .textContentType(contentType)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(isLast ? .done : .next)
  }

  @ViewBuilder
  private var input: some View {
    if field.isSecret {
      SecureField(field.label, text: text, prompt: prompt)
    } else {
      TextField(field.label, text: text, prompt: prompt)
    }
  }

  private var prompt: Text? { field.placeholder.map { Text($0) } }

  private var contentType: UITextContentType? {
    if field.isSecret { return .oneTimeCode }
    return field.type == .email ? .emailAddress : nil
  }

  private var keyboard: UIKeyboardType {
    switch field.type {
    case .email: .emailAddress
    case .url: .URL
    default: .default
    }
  }

  private var text: Binding<String> {
    Binding(
      get: { model.value(for: field.key)?.text ?? "" },
      set: { model.setValue($0.isEmpty ? nil : .string($0), for: field.key) }
    )
  }
}
