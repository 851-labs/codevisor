#if DEBUG
  import CodevisorCore
  import CodevisorUI
  import SwiftUI

  enum ReferenceSheet: String, Identifiable {
    case machine, skill, editSkill, importSkill, mcp, harness, email
    case pluginInstall, pluginAccount, pluginEdit, provider, providerList
    var id: String { rawValue }
  }

  @MainActor @Observable
  final class ReferenceSheetState {
    static let shared = ReferenceSheetState()
    var selection: ReferenceSheet?
    let palette = CommandPalette()
    var prompt: ReferencePrompt?
    var showNewProject = false
    var computerUse = false
    var botEditor: BotEditorTarget?
  }

  struct ReferenceSettings: View {
    @Environment(AppEnvironment.self) private var environment
    @Bindable private var sheets = ReferenceSheetState.shared
    @State private var catalogEntry: ServerPluginCatalogEntry?
    @State private var notebook: ServerMcpServer?
    @State private var accountSpec: ServerPluginAccountSpec?
    @State private var plugins = PluginSettingsModel()
    @State private var pi: ServerHarness?
    @State private var harness: ServerHarness?

    private var client: any CodevisorServerClienting {
      environment.machines.client(for: CodevisorMachine.local.id)
    }

    var body: some View {
      SettingsView()
        .frame(minHeight: ReferenceRun.current?.height ?? 820)
        .task {
          let harnesses = try? await client.listHarnesses()
          harness = harnesses?.first
          pi = harnesses?.first { $0.id == "pi" }
          catalogEntry = try? await client.pluginCatalogEntry(id: "library")
          notebook = try? await client.listMcpServers().first { $0.id == "notes" }
          accountSpec = try? await client.pluginCatalogEntry(id: "notes").accounts
        }
        .sheet(item: $sheets.selection) { selection in
          content(selection)
            .preferredColorScheme(ReferenceRun.current?.appearance == "dark" ? .dark : .light)
        }
    }

    @ViewBuilder
    private func content(_ sheet: ReferenceSheet) -> some View {
      switch sheet {
      case .machine:
        if let machine = environment.machines.cloudMachine(forMachineId: "cloud:mac-studio") {
          EditMachineSheet(
            machine: machine, icon: environment.machines.icon(for: machine), isLocal: false,
            onSave: { _, _ in }, onDisconnect: {})
        }
      case .skill: SkillCreateSheet { _, _, _ in }
      case .editSkill:
        SkillEditorSheet(
          name: "release-notes", load: { try await client.skillContent(directoryName: "release-notes") },
          onSave: { _ in })
      case .importSkill: SkillRemoteImportSheet(discover: { _ in [] }, onImport: { _, _ in })
      case .mcp: McpServerEditorSheet { _ in }
      case .harness:
        if let harness { HarnessDetailSheet(harness: harness) }
      case .provider, .providerList:
        if let pi {
          PiProviderAuthenticationView(
            harness: pi, onChange: { _ in },
            signInRequest: sheet == .provider ? HarnessMachineSignIn(providerId: "orchard") : nil
          )
          .environment(\.settingsMachineId, CodevisorMachine.local.id)
        }
      case .pluginInstall:
        if let catalogEntry {
          PluginCatalogInstallSheet(
            entry: catalogEntry, catalog: plugins.catalog(using: client), plugins: plugins, client: client)
        }
      case .pluginAccount, .pluginEdit:
        if let notebook, let accountSpec {
          let account = ServerPluginAccount(
            id: "design", plugin: notebook.id, label: "Design", method: "manual",
            values: ["workspace": .string("Design")], secretsSet: ["token"])
          let editing =
            sheet == .pluginEdit
            ? PluginAccountEditing(account: account, spec: accountSpec)
            : PluginAccountEditing(newAccountFor: accountSpec)
          PluginAccountEditorSheet(
            editing: editing, model: PluginAccountsModel(server: notebook, client: client, spec: accountSpec))
        }
      case .email: CloudEmailAuthSheet(cloud: environment.cloud)
      }
    }
  }
#endif
