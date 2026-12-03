import CodevisorCore
import CodevisorUI
import SwiftUI

struct GitRequiredSheet: View {
  @State private var install = GitInstallProgress.notStarted

  var body: some View {
    SetupSheetLayout(header: header) {
      GitInstallStatus(install: install)
    } footer: {
      SheetPrimaryButton("Install", isEnabled: install != .opening, fillsWidth: true, action: openInstaller)
    }
    .animation(.snappy(duration: 0.2), value: install)
    .interactiveDismissDisabled()
    .onAppear { captureStep("shown") }
    .onDisappear { captureStep("resolved") }
  }

  private var header: SetupSheetHeader {
    SetupSheetHeader(
      symbol: "hammer",
      title: "Codevisor Needs Apple's Developer Tools",
      subtitle: "They include Git, which Codevisor uses to work with your projects."
    )
  }

  private func openInstaller() {
    install = .opening
    Task {
      let failure = await AppleDeveloperToolsInstaller.open()
      install = failure.map(GitInstallProgress.failed) ?? .waiting
      captureStep(failure == nil ? "installer_opened" : "installer_failed")
    }
  }

  private func captureStep(_ step: String) {
    Analytics.capture(.gitSetup, properties: ["step": .string(step)])
  }
}
