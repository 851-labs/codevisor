import CodevisorCore
import SwiftUI

struct SandboxEditProviderPage: View {
  let provider: ServerSandboxProvider
  let vendor: ServerSandboxVendor
  let model: SandboxSettingsModel
  let client: any SandboxClienting
  let onDone: () -> Void
  @State private var draft: SandboxProviderDraft
  @State private var isSaving = false
  @State private var deletionStatus: String?
  @State private var deleting: ServerSandboxProvider?

  init(
    provider: ServerSandboxProvider,
    vendor: ServerSandboxVendor,
    model: SandboxSettingsModel,
    client: any SandboxClienting,
    onDone: @escaping () -> Void
  ) {
    self.provider = provider
    self.vendor = vendor
    self.model = model
    self.client = client
    self.onDone = onDone
    _draft = State(initialValue: SandboxProviderDraft(vendor: vendor, provider: provider))
  }

  var body: some View {
    SandboxSettingsForm(
      title: "Edit Provider", subtitle: vendor.setupInstructions, actionTitle: "Save",
      canAct: draft.canSave && deleting == nil, status: deletionStatus, isBusy: isSaving,
      errorMessage: model.error(outside: draft.shownFields.map(\.key)), onAction: save, onDelete: delete
    ) {
      SandboxProviderFields(draft: $draft, vendor: vendor, model: model)
      SandboxDeleteSection(title: "Delete Provider", onDelete: delete)
        .disabled(!canDelete)
    }
    .modifier(
      SandboxProviderDeletion(
        provider: $deleting, model: model, client: client, status: $deletionStatus, onDeleted: onDone)
    )
    .onAppear { model.errorMessage = nil }
  }

  private func save() {
    isSaving = true
    Task {
      let outcome = await model.save(draft, using: client)
      isSaving = false
      switch outcome {
      case .saved: onDone()
      case let .choose(field): draft.offer(field)
      case .failed: break
      }
    }
  }

  private func delete() {
    guard canDelete else { return }
    deleting = provider
  }

  private var canDelete: Bool {
    !isSaving && deleting == nil && deletionStatus == nil
  }
}
