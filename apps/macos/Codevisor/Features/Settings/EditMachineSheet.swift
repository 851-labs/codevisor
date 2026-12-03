import CodevisorCore
import CodevisorUI
import SwiftUI

struct EditMachineSheet: View {
  @Environment(\.dismiss) private var dismiss
  @State private var name: String
  @State private var pickedIcon: String?
  private let shownIcon: String
  let isLocal: Bool
  let onSave: (_ name: String, _ pickedIcon: String?) -> Void
  let onDisconnect: (() -> Void)?

  init(
    machine: CloudMachine,
    icon: MachineIcon,
    isLocal: Bool,
    onSave: @escaping (_ name: String, _ pickedIcon: String?) -> Void,
    onDisconnect: (() -> Void)?
  ) {
    self.isLocal = isLocal
    self.onSave = onSave
    self.onDisconnect = onDisconnect
    _name = State(initialValue: machine.name)
    shownIcon = icon.systemImage
  }

  private var icon: String { pickedIcon ?? shownIcon }

  private var trimmedName: String {
    name.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  var body: some View {
    SetupSheetLayout(header: header) {
      SetupSheetForm {
        Section {
          TextField("Name", text: $name, prompt: Text("Machine name"))
          Picker("Icon", selection: Binding(get: { icon }, set: { pickedIcon = $0 })) {
            ForEach(MachineIcon.choices) { choice in
              Label(choice.title, systemImage: choice.systemImage)
                .tag(choice.systemImage)
            }
          }
          .pickerStyle(.menu)
        }
      }
    } footer: {
      Button("Cancel") { dismiss() }
        .keyboardShortcut(.cancelAction)
      if let onDisconnect {
        Button("Disconnect…", role: .destructive) {
          onDisconnect()
          dismiss()
        }
        .foregroundStyle(.red)
      }
      Spacer()
      SheetPrimaryButton("Save", isEnabled: !trimmedName.isEmpty) {
        onSave(trimmedName, pickedIcon)
        dismiss()
      }
    }
  }

  private var header: SetupSheetHeader {
    SetupSheetHeader(
      symbol: nil,
      title: trimmedName.isEmpty ? "Machine" : trimmedName,
      subtitle: isLocal ? "This Mac" : "Codevisor Cloud",
      icon: AnyView(MachineIconTile(symbol: icon))
    )
  }
}

private struct MachineIconTile: View {
  let symbol: String

  var body: some View {
    Image(systemName: symbol)
      .font(.system(size: 26))
      .symbolRenderingMode(.monochrome)
      .foregroundStyle(.white)
      .frame(width: 52, height: 52)
      .background(Color.accentColor.gradient, in: .rect(cornerRadius: 12, style: .continuous))
      .contentTransition(.symbolEffect(.replace))
      .accessibilityHidden(true)
  }
}
