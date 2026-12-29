import CodevisorCore
import SwiftUI

public struct SandboxSignInSection: View {
  @Environment(AppEnvironment.self) private var environment
  @Binding private var sheet: SandboxSettingsSheet?

  public init(sheet: Binding<SandboxSettingsSheet?>) {
    _sheet = sheet
  }

  private var signIns: SandboxSignIns { environment.machines.sandboxSignIns }

  public var body: some View {
    if let cloud = environment.cloud.sandboxClient, environment.sandboxSettings.consent?.agreed == true {
      Section {
        switch signIns.state {
        case .loading:
          ProgressView("Loading sign-ins…")
        case .failed:
          Button("Retry Loading Sign-Ins") { Task { await signIns.refresh(using: cloud) } }
        case .ready:
          ForEach(CloudSandboxHarness.allCases, id: \.self) { harness in
            row(harness)
          }
        }
      } header: {
        Text("Sandbox Agents")
      } footer: {
        Text("Add an API key for the agent you want to use. Codevisor Cloud stores it for your sandboxes.")
      }
    }
  }

  private func row(_ harness: CloudSandboxHarness) -> some View {
    let account = signIns.selected.first { $0.harnessId == harness.rawValue }
    return LabeledContent {
      Button(account == nil ? "Add API Key…" : "Use Another Key…") { sheet = .signIn(harness) }
    } label: {
      Text(HarnessRegistry.displayName(for: harness.rawValue))
      if let account { Text(account.label).foregroundStyle(.secondary) }
    }
  }
}
