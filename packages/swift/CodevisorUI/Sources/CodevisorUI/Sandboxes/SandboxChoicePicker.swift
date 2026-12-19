import CodevisorCore
import SwiftUI

struct SandboxChoicePicker: View {
  let field: ServerSandboxField
  @Binding var selection: String

  var body: some View {
    Group {
      if choices.contains(where: { $0.hourlyRateUSD != nil }) {
        pricedMenu
      } else {
        Picker(field.label, selection: $selection) {
          ForEach(choices, id: \.value) { Text($0.label).tag($0.value) }
        }
        .pickerStyle(.menu)
      }
    }
    .onChange(of: field.choices, initial: true) { fit() }
  }

  private var pricedMenu: some View {
    LabeledContent(field.label) {
      Menu {
        Picker(field.label, selection: $selection) {
          ForEach(choices, id: \.value) { choice in
            priceLabel(choice).tag(choice.value)
          }
        }
        .pickerStyle(.inline)
        .labelsHidden()
      } label: {
        HStack(spacing: 5) {
          Text(choices.first(where: { $0.value == selection })?.label ?? selection)
            .multilineTextAlignment(.trailing)
          #if os(iOS)
            Image(systemName: "chevron.up.chevron.down")
              .font(.caption.weight(.medium))
              .accessibilityHidden(true)
          #endif
        }
      }
    }
  }

  private var choices: [ServerSandboxField.Choice] { field.choices ?? [] }

  private func priceLabel(_ choice: ServerSandboxField.Choice) -> Text {
    guard let rate = choice.hourlyRateUSD else { return Text(choice.label) }
    return Text("\(choice.label) · \(rate, format: .currency(code: "USD"))/hr")
  }

  private func fit() {
    guard !selection.isEmpty, !choices.contains(where: { $0.value == selection }),
      let largest = choices.last(where: { Double($0.value) != nil })
    else { return }

    selection = largest.value
  }
}
