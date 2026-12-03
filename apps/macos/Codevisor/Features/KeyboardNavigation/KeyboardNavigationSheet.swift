import CodevisorUI
import SwiftUI

struct KeyboardNavigationSheet: View {
  let setting: KeyboardNavigationSetting
  let onNotNow: () -> Void

  @Environment(\.dismiss) private var dismiss

  var body: some View {
    SetupSheetLayout(
      header: SetupSheetHeader(
        symbol: nil, title: "Tab through everything", subtitle: "Turn on keyboard navigation for your Mac.")
    ) {
      KeyboardNavigationFocusDemo()
    } footer: {
      Button("Not Now", action: notNow)
        .keyboardShortcut(.cancelAction)
      Spacer()
      SheetPrimaryButton("Turn On", action: turnOn)
    }
  }

  private func notNow() {
    onNotNow()
    dismiss()
  }

  private func turnOn() {
    setting.turnOn()
    dismiss()
  }
}
