import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountEditorScreen: View {
  @Environment(\.dismiss) private var dismiss
  @State private var editing: PluginAccountEditing
  let model: PluginAccountsModel

  init(editing: PluginAccountEditing, model: PluginAccountsModel) {
    _editing = State(initialValue: editing)
    self.model = model
  }

  var body: some View {
    NavigationStack {
      Form {
        PluginAccountFormSections(editing: $editing, errorMessage: model.errorMessage)
      }
      .navigationTitle(editing.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", role: .cancel) { Task { await closeWithoutSaveOffer() } }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(editing.submitTitle) { Task { await submit() } }
            .disabled(!editing.canSubmit || model.isWorking)
        }
      }
    }
    .interactiveDismissDisabled(editing.draft.hasTypedSecret)
    .background(SheetDismissAttemptObserver { Task { await closeWithoutSaveOffer() } })
  }

  private func submit() async {
    guard await model.submit(editing), model.errorMessage == nil else { return }
    await closeWithoutSaveOffer()
  }

  private func closeWithoutSaveOffer() async {
    editing.draft.clearSecretValues()
    try? await Task.sleep(for: .milliseconds(100))
    dismiss()
  }
}
