import CodevisorCore
import SwiftUI

struct PluginAccountGuideFieldStyle: ViewModifier {
  let field: ServerConfigField
  let isLastStep: Bool

  #if os(macOS)
    func body(content: Content) -> some View {
      content
        .textFieldStyle(.roundedBorder)
        .controlSize(.large)
    }
  #else
    func body(content: Content) -> some View {
      content
        .textFieldStyle(.plain)
        .font(.body)
        .keyboardType(ConfigFieldKeyboard.keyboard(for: field.type))
        .textContentType(ConfigFieldKeyboard.contentType(for: field.type))
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .submitLabel(isLastStep ? .done : .continue)
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
  #endif
}
