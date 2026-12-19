import CodevisorCore
import SwiftUI

struct SandboxProfileFields: View {
  @Binding var draft: SandboxProfileDraft
  let vendor: ServerSandboxVendor
  let model: SandboxSettingsModel
  var onCommit: (() -> Void)?
  var onDelete: (() -> Void)?

  var body: some View {
    Section {
      SandboxFieldNotes(error: model.error(on: SandboxProfileDraft.nameKey)) {
        SandboxTextInput(label: "Profile name", prompt: "", text: $draft.name, onCommit: onCommit)
      }
      ForEach(fields(in: nil)) { field in row(field) }
      if let rate = model.gpuHourlyRate(in: draft) {
        LabeledContent("GPU cost while running") {
          Text("\(rate, format: .currency(code: "USD"))/hr")
            .monospacedDigit()
            .fontWeight(.medium)
        }
        .id(rate)
      }
    } header: {
      HStack(spacing: 6) {
        CodevisorSymbol.sandboxVendor(vendor.id)
        Text(providerTitle)
      }
    }

    if !lifecycle.isEmpty {
      Section {
        ForEach(lifecycle) { field in row(field) }
      } footer: {
        ForEach(lifecycle) { field in
          if let note = field.description { Text(note) }
        }
      }
    }

    Section {
      SandboxAdvancedFields(fields: fields(in: .advanced), draft: draft.fields, refusedKey: model.refusedFieldKey) {
        row($0)
      }
    } footer: {
      if let onDelete {
        SandboxDeleteFooter(title: "Delete…", help: "Delete this profile", onDelete: onDelete)
      }
    }
  }

  private var providerTitle: String {
    guard let provider = model.provider(draft.providerId) else { return vendor.displayName }
    return model.title(of: provider)
  }

  private var lifecycle: [ServerSandboxField] { fields(in: .lifecycle) }

  private func fields(in section: ServerSandboxField.Section?) -> [ServerSandboxField] {
    vendor.profileFields.filter { $0.section == section && !draft.fields.isReplaced($0) }
  }

  private func row(_ field: ServerSandboxField) -> some View {
    SandboxFieldRow(
      field: model.offered(field, in: draft), draft: $draft.fields, hosts: model.hosts(for: field.capability),
      steps: model.steps(for: field, in: draft), error: model.error(on: field.key), onCommit: onCommit)
  }
}
