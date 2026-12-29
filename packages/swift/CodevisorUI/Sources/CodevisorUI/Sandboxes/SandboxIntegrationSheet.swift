import CodevisorCore
import SwiftUI

#if os(iOS)
  struct SandboxIntegrationSheet: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    let setup: SandboxSettingsSheet.Integration
    let cloud: CloudSandboxClient
    @State private var name = ""
    @State private var url = ""
    @State private var token = ""
    @State private var busy = false
    @State private var failure: String?
    @State private var plugins: [CloudSandboxPlugin]?
    @State private var pluginId: String?
    @State private var accountId: String?
    @State private var accounts: [CloudSandboxPlugin.Account] = []
    @State private var values: [String: String] = [:]
    @State private var confirmRemoval = false

    private var plugin: CloudSandboxPlugin? { plugins?.first { $0.id == pluginId } }
    private var account: CloudSandboxPlugin.Account? { accounts.first { $0.id == accountId } }
    private var title: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var endpoint: String { url.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var secret: String { token.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var canSave: Bool {
      if setup == .github { return !secret.isEmpty }
      guard let plugin else { return !title.isEmpty && CloudSandboxEnvironment.acceptsHTTPS(endpoint) }
      if plugin.accounts.oauth != nil { return !secret.isEmpty }
      return plugin.accounts.fields.allSatisfy { !$0.required || values[$0.key]?.isEmpty == false }
    }

    var body: some View {
      NavigationStack {
        SandboxSettingsForm(
          title: setup.rawValue, actionTitle: "Save", canAct: canSave, isBusy: busy,
          errorMessage: failure, onAction: { save() }
        ) {
          Group {
            switch setup {
            case .github:
              Section {
                SandboxTextInput(label: "GitHub token", prompt: "Access token", text: $token, isSecret: true)
              } footer: {
                Text("Codevisor Cloud uses this token to clone private GitHub repositories in your sandboxes.")
              }
            case .project:
              Section {
                SandboxTextInput(label: "Project", prompt: "Name", text: $name)
                SandboxTextInput(
                  label: "Repository", prompt: "https://github.com/owner/repo", text: $url, keyboard: .url)
              } footer: {
                Text("Choose this project in New Chat. Use an HTTPS URL without credentials or query parameters.")
              }
            case .plugin:
              pluginSetup
            }
          }
          .disabled(busy)
        }
        .environment(\.sandboxSheetCancel, SandboxSheetAction { if !busy { dismiss() } })
        .task {
          guard setup == .plugin else { return }
          plugins = try? await cloud.bundledSandboxPlugins()
          if plugins == nil, !Task.isCancelled { failure = "Couldn’t load bundled plugins. Reopen to retry." }
        }
      }
      .interactiveDismissDisabled(busy)
    }

    @ViewBuilder private var pluginSetup: some View {
      Picker("Plugin", selection: $pluginId) {
        Text("HTTPS MCP").tag(String?.none)
        ForEach(plugins ?? []) { plugin in
          Text(plugin.name).tag(Optional(plugin.id))
        }
      }
      .onChange(of: pluginId) {
        accounts = []
        accountId = nil
        clearFields()
      }
      .task(id: pluginId) {
        guard let plugin, let loaded = try? await cloud.pluginAccounts(for: plugin), !Task.isCancelled else { return }
        accounts = loaded
      }

      if let plugin {
        accountFields(for: plugin)
      } else {
        Section {
          SandboxTextInput(label: "Plugin", prompt: "Name", text: $name)
          SandboxTextInput(label: "MCP URL", prompt: "https://…", text: $url, keyboard: .url)
          SandboxTextInput(label: "Bearer token", prompt: "Optional", text: $token, isSecret: true)
        } footer: {
          Text(
            "Use a public HTTPS endpoint without credentials or query parameters. Saving replaces any plugin with this name, including its token."
          )
        }
      }
    }

    @ViewBuilder private func accountFields(for plugin: CloudSandboxPlugin) -> some View {
      if !accounts.isEmpty {
        Picker("Account", selection: $accountId) {
          Text("New Account").tag(String?.none)
          ForEach(accounts) { Text($0.label).tag(Optional($0.id)) }
        }
        .onChange(of: accountId) {
          clearFields()
          name = account?.label ?? ""
        }
      }
      Section {
        SandboxTextInput(label: "Label", prompt: "Optional", text: $name)
        if plugin.accounts.oauth != nil {
          SandboxTextInput(label: "Access token", prompt: "OAuth token", text: $token, isSecret: true)
        } else {
          ForEach(plugin.accounts.fields) { field in
            SandboxTextInput(
              label: field.label, prompt: field.required ? "Required" : "Optional",
              text: Binding(get: { values[field.key] ?? "" }, set: { values[field.key] = $0 }), isSecret: field.isSecret
            )
          }
        }
      } footer: {
        Text("Saving enables \(plugin.name) and stores this account in Codevisor Cloud.")
      }
      if let account {
        Button("Revoke Account…", role: .destructive) { confirmRemoval = true }
          .confirmationDialog("Revoke \(account.label)?", isPresented: $confirmRemoval, titleVisibility: .visible) {
            Button("Revoke Account", role: .destructive) { save(revoking: true) }
          }
      }
    }

    private func clearFields() {
      name = ""
      token = ""
      values = [:]
      url = ""
      failure = nil
    }

    private func save(revoking: Bool = false) {
      guard !busy, environment.sandboxSettings.consent?.agreed == true else { return }
      busy = true
      failure = nil
      Task {
        defer { busy = false }
        do {
          switch setup {
          case .github:
            try await cloud.saveGitHubToken(secret)
          case .project:
            try await cloud.addSandboxProject(name: title, repoUrl: endpoint)
            await environment.refreshSandboxProjects()
          case .plugin:
            try await savePlugin(revoking: revoking)
          }
          clearFields()
          await environment.machines.sandboxSignIns.refresh(using: cloud)
          dismiss()
        } catch {
          failure = "Couldn’t update Codevisor Cloud. Check the details and try again."
        }
      }
    }

    private func savePlugin(revoking: Bool) async throws {
      if revoking {
        guard let plugin, let account else { throw CancellationError() }
        try await cloud.revokePluginAccount(account, for: plugin)
      } else if let plugin {
        try await cloud.savePluginAccount(
          for: plugin, replacing: accountId, label: title, values: values.filter { !$0.value.isEmpty },
          accessToken: secret)
      } else {
        try await cloud.saveSandboxPlugin(name: title, url: endpoint, bearerToken: secret)
      }
    }
  }
#endif
