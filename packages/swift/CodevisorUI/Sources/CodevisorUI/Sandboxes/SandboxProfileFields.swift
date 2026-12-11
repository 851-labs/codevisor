import CodevisorCore
import SwiftUI

struct SandboxProfileFields<Leading: View, Footer: View>: View {
  @Binding var draft: SandboxProfileDraft
  let vendor: ServerSandboxVendor
  let model: SandboxSettingsModel
  var onCommit: (() -> Void)?
  @ViewBuilder let leading: () -> Leading
  @ViewBuilder let footer: () -> Footer

  init(
    draft: Binding<SandboxProfileDraft>,
    vendor: ServerSandboxVendor,
    model: SandboxSettingsModel,
    onCommit: (() -> Void)? = nil,
    @ViewBuilder leading: @escaping () -> Leading,
    @ViewBuilder footer: @escaping () -> Footer
  ) {
    _draft = draft
    self.vendor = vendor
    self.model = model
    self.onCommit = onCommit
    self.leading = leading
    self.footer = footer
  }

  init(draft: Binding<SandboxProfileDraft>, vendor: ServerSandboxVendor, model: SandboxSettingsModel)
  where Leading == EmptyView, Footer == EmptyView {
    self.init(draft: draft, vendor: vendor, model: model) {
      EmptyView()
    } footer: {
      EmptyView()
    }
  }

  var body: some View {
    Section {
      leading()
      SandboxFieldNotes(error: model.error(on: SandboxProfileDraft.nameKey)) {
        SandboxTextInput(label: "Name", prompt: "", text: $draft.name, onCommit: onCommit)
      }
      ForEach(vendor.profileFields.filter { !draft.fields.isReplaced($0) }) { field in
        SandboxFieldRow(
          field: model.offered(field, in: draft), draft: $draft.fields, hosts: model.hosts(for: field.capability),
          steps: model.steps(for: field, in: draft), error: model.error(on: field.key), onCommit: onCommit)
      }
    } footer: {
      footer()
    }
  }
}
