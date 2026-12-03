import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountEditorSheet: View {
  @Environment(\.dismiss) private var dismiss
  @State private var editing: PluginAccountEditing
  let model: PluginAccountsModel

  init(editing: PluginAccountEditing, model: PluginAccountsModel) {
    _editing = State(initialValue: editing)
    self.model = model
  }

  var body: some View {
    SetupSheet(
      symbol: nil,
      title: editing.title,
      primaryTitle: editing.submitTitle,
      cancelTitle: "Cancel",
      canContinue: editing.canSubmit && !model.isWorking,
      onCancel: { dismiss() },
      onContinue: { Task { await submit() } },
      stepsInCard: false
    ) {
      SetupSheetForm {
        PluginAccountFormSections(editing: $editing, errorMessage: model.errorMessage)
      }
    }
  }

  private func submit() async {
    guard await model.submit(editing), model.errorMessage == nil else { return }
    dismiss()
  }
}
