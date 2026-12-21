import CodevisorCore
import SwiftUI

struct SandboxProviderFields: View {
  @Binding var draft: SandboxProviderDraft
  let vendor: ServerSandboxVendor
  let model: SandboxSettingsModel

  var body: some View {
    Section {
      ForEach(draft.shownFields.filter { $0.section != .advanced }) { field in row(field) }
    }
    .onAppear(perform: chooseOnlyMac)
    .onChange(of: vendor.id) { _, _ in chooseOnlyMac() }

    SandboxAdvancedFields(
      fields: draft.shownFields.filter { $0.section == .advanced }, draft: draft.fields,
      refusedKey: model.refusedFieldKey
    ) {
      row($0)
    } footer: {
      if let instructions {
        Text(instructions)
      }
    }
  }

  private var instructions: String? {
    if let setup = vendor.setupInstructions { return setup }
    return vendor.providerFields.first { $0.type == .secret }?.help
  }

  private func row(_ field: ServerSandboxField) -> some View {
    SandboxFieldRow(
      field: field, draft: $draft.fields, secretSaved: draft.secretsSet.contains(field.key),
      hosts: model.hosts(for: field.capability), error: model.error(on: field.key))
  }

  private func chooseOnlyMac() {
    for field in vendor.providerFields where field.type == .machine {
      let hosts = model.hosts(for: field.capability)
      guard hosts.count == 1, draft.fields.text[field.key, default: ""].isEmpty else { continue }
      draft.fields.text[field.key] = hosts[0].serverId
    }
  }
}
