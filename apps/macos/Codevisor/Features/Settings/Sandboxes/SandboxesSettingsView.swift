import CodevisorCore
import CodevisorUI
import SwiftUI

struct SandboxesSettingsView: View {
  @Environment(AppEnvironment.self) private var environment
  let model: SandboxSettingsModel
  @State private var sheet: SandboxSettingsSheet?
  @State private var deleting: ServerSandboxProvider?

  private var router: SettingsRouter { SettingsRouter.shared }

  private var client: any SandboxClienting {
    RoutedSandboxClient(
      cloud: environment.cloud.sandboxClient, machine: environment.machines.client(for: CodevisorMachine.local.id))
  }

  var body: some View {
    Group {
      if model.hasNothingSetUp {
        SandboxEmptyState { sheet = .newProvider }
      } else {
        Form {
          SandboxConsentSection(model: model, client: client)
          SandboxProviderSections(model: model, sheet: $sheet, deleting: $deleting)
        }
        .formStyle(.grouped)
      }
    }
    .settingsAddToolbarItem {
      SettingsAddButton("Add Provider") { sheet = .newProvider }
        .disabled(!model.hasLoaded)
    }
    .modifier(SandboxSettingsSheets(sheet: $sheet, model: model, client: client))
    .modifier(SandboxProviderDeletion(provider: $deleting, model: model, client: client))
    .alert("Couldn’t change sandboxes", isPresented: errorShown) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(model.errorMessage ?? "")
    }
    .task(id: reloadKey) {
      await model.load(from: client, machines: reachableMachines)
    }
  }

  private var reloadKey: [String] {
    let revisions = SandboxSettingsModel.syncNamespaces.map { environment.configSync.revisionsByNamespace[$0] ?? 0 }
    return environment.machines.allMachines.map(\.id) + revisions.map(String.init)
      + [String(environment.cloud.sandboxClient != nil)]
  }

  private var reachableMachines: [SandboxMachine] {
    environment.machines.allMachines
      .filter { environment.machines.availability(for: $0.id) == .ready }
      .map { SandboxMachine(name: $0.name, client: environment.machines.client(for: $0.id)) }
  }

  private var errorShown: Binding<Bool> {
    Binding(
      get: { model.errorMessage != nil && router.panePath.isEmpty && sheet == nil },
      set: { if !$0 { model.errorMessage = nil } }
    )
  }
}
