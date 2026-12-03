import CodevisorClient
import CodevisorCore
import CodevisorUI
import SwiftUI

struct ClaudeCodeLoginSheet: View {
  let question: ServerFirstRunClaudeCodeLogin
  let login: FirstRunClaudeCodeLogin

  var body: some View {
    SetupSheetLayout(header: header) {
      ClaudeCodeLoginStatus(login: login)
    } footer: {
      Group {
        Button("Not Now") { answer(.notNow) }
          .keyboardShortcut(.cancelAction)
        Spacer()
        Button("Sign In…") { answer(.signIn) }
        SheetPrimaryButton("Transfer") { answer(.transfer) }
      }
      .disabled(login.isAnswering)
    }
    .animation(.snappy(duration: 0.2), value: login.isAnswering)
    .interactiveDismissDisabled()
  }

  private var header: SetupSheetHeader {
    SetupSheetHeader(
      symbol: nil,
      title: "Use Your Claude Code Sign-In?",
      subtitle: explanation,
      icon: AnyView(
        HarnessIcon(harnessId: "claude-code", size: 30, weight: .medium)
          .foregroundStyle(.secondary)
          .accessibilityHidden(true))
    )
  }

  private var explanation: String {
    guard let email = question.email else { return "Transferring it signs you out of Claude Code on this Mac." }
    return "Transferring \(email) signs you out of Claude Code on this Mac."
  }

  private func answer(_ choice: ServerFirstRunClaudeCodeLoginAnswer.Choice) {
    Task { await login.answer(choice) }
  }
}
