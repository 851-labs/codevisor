import SwiftUI

struct SandboxSettingsForm<Content: View>: View {
  @Environment(\.sandboxSheetCancel) private var cancel
  @Environment(\.sandboxSheetBack) private var back
  let title: String
  var subtitle: String?
  var actionTitle: String?
  var canAct = true
  var status: String?
  var isBusy = false
  var errorMessage: String?
  var onAction: () -> Void = {}
  var onDelete: (() -> Void)?
  @ViewBuilder let content: Content

  var body: some View {
    #if os(macOS)
      SetupSheet(
        symbol: nil, title: title, subtitle: subtitle, primaryTitle: actionTitle, cancelTitle: "Cancel",
        canContinue: canAct && status == nil, status: status, isBusy: isBusy, onCancel: { cancel?() },
        onBack: back.map { back in { back() } }, onContinue: onAction, onDelete: onDelete, stepsInCard: false
      ) {
        SandboxSheetFields(errorMessage: errorMessage) { content }
      }
    #else
      Form {
        if let subtitle {
          Section {
            Text(subtitle)
              .font(.callout)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
              .frame(maxWidth: .infinity)
              .listRowInsets(EdgeInsets())
              .listRowBackground(Color.clear)
          }
        }
        SandboxSheetError(message: errorMessage)
        content
      }
      .formStyle(.grouped)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if let cancel {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", role: .cancel) { cancel() }
          }
        }
        if let actionTitle {
          SheetConfirmToolbarItem(actionTitle, isEnabled: canAct && status == nil, isBusy: isBusy, action: onAction)
        }
      }
      .sheetStatus(status)
    #endif
  }
}
