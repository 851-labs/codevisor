import CodevisorCore
import SwiftUI

#if os(iOS)
  public struct SandboxIntegrationsSection: View {
    @Environment(AppEnvironment.self) private var environment
    @Binding private var sheet: SandboxSettingsSheet?
    @State private var state: LoadState = .loading

    private enum LoadState {
      case loading
      case ready(CloudSandboxEnvironment)
      case failed
    }

    public init(sheet: Binding<SandboxSettingsSheet?>) {
      _sheet = sheet
    }

    public var body: some View {
      if environment.sandboxSettings.consent?.agreed == true, let cloud = environment.cloud.sandboxClient {
        Section("Sandbox Integrations") {
          switch state {
          case let .ready(status):
            integrationRows(status)
          case .failed:
            Button("Retry Loading Integrations") { Task { await load(cloud) } }
          case .loading:
            ProgressView("Loading integrations…")
          }
        }
        .task(id: sheet) {
          if sheet == nil { await load(cloud) }
        }
      }
    }

    private func load(_ cloud: CloudSandboxClient) async {
      if case .failed = state { state = .loading }
      let updated = try? await cloud.sandboxEnvironment()
      guard !Task.isCancelled else { return }
      state = updated.map(LoadState.ready) ?? .failed
    }

    @ViewBuilder
    private func integrationRows(_ status: CloudSandboxEnvironment) -> some View {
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
#endif
