import CodevisorCore
import SwiftUI

#if os(iOS)
  public struct SandboxIntegrationsSection: View {
    @Environment(AppEnvironment.self) private var environment
    @Binding private var sheet: SandboxSettingsSheet?

    public init(sheet: Binding<SandboxSettingsSheet?>) {
      _sheet = sheet
    }

    public var body: some View {
      if environment.sandboxSettings.consent?.agreed == true,
        case let .ready(status) = environment.machines.sandboxSignIns.state
      {
        Section("Sandbox Integrations") {
          ForEach(status.plugins, id: \.name) { plugin in
            LabeledContent(plugin.name, value: plugin.enabled ? "Enabled" : "Disabled")
          }
          Button("Add or Update Plugin…") { sheet = .integration(.plugin) }
          if status.canSaveGitHubToken {
            Button(status.gitHosts.isEmpty ? "Add GitHub Token…" : "Replace GitHub Token…") {
              sheet = .integration(.github)
            }
          }
          Button("Add Project…") { sheet = .integration(.project) }
        }
      }
    }
  }
#endif
