import CodevisorCore
import SwiftUI

struct SandboxSignInSheet: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  let harness: CloudSandboxHarness
  @State private var apiKey = ""
  @State private var saving = false
  @State private var error: String?

  var body: some View {
    Group {
      #if os(macOS)
        form
      #else
        NavigationStack { form }
      #endif
    }
    .environment(\.sandboxSheetCancel, SandboxSheetAction { dismiss() })
    .interactiveDismissDisabled(saving)
  }

  private var form: some View {
    SandboxSettingsForm(
      title: HarnessRegistry.displayName(for: harness.rawValue), actionTitle: "Save",
      canAct: !apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      isBusy: saving, errorMessage: error, onAction: save
    ) {
      Section {
        SandboxTextInput(
          label: "API key", prompt: harness == .codex ? "OpenAI API key" : "Anthropic API key",
          text: $apiKey, isSecret: true
        )
        .disabled(saving)
      } footer: {
        Text("Saving selects this account for new sandboxes. The agent checks the key on first use.")
      }
    }
  }

  private func save() {
    guard !saving, let cloud = environment.cloud.sandboxClient, environment.sandboxSettings.consent?.agreed == true
    else { return }
    saving = true
    error = nil
    Task {
      defer { saving = false }
      do {
        try await environment.machines.sandboxSignIns.save(apiKey, for: harness, using: cloud)
        apiKey = ""
        dismiss()
      } catch {
        self.error = "Couldn’t save the API key in Codevisor Cloud. Check your sign-in and try again."
      }
    }
  }
}
