import CodevisorClient
import CodevisorCore
import CodevisorUI
import SwiftUI

struct WorkspaceInspectorMachineView: View {
  let serverId: String
  let isActive: Bool
  let client: any CodevisorServerClienting
  let desktop: CodevisorMachine?
  let desktopExpansion: Binding<Bool>
  let statsExpansion: Binding<Bool>
  let onOpenDesktop: () -> Void
  let onOpenTerminal: ((TerminalToOpen) -> Void)?
  @Environment(AppEnvironment.self) private var environment
  @State private var model = WorkspaceInspectorMachineModel()

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        if let desktop {
          MachineDesktopInspectorCard(
            machine: desktop, isExpanded: desktopExpansion, isActive: isActive, onOpen: onOpenDesktop,
            onOpenTerminal: onOpenTerminal)
        }
        if let stats = model.stats(for: serverId) {
          WorkspaceInspectorMachineSection(
            stats: stats, connection: connection,
            latencyMilliseconds: model.latency(for: serverId), isExpanded: statsExpansion)
        }
      }
      .padding(.vertical, 10)
    }
    .task(id: isActive ? serverId : nil) {
      guard isActive else { return }
      await model.poll(serverId: serverId, client: client)
    }
  }

  private var connection: MachineConnectionPresentation? {
    environment.machines.machine(for: serverId).map { MachineConnectionPresentation($0, environment: environment) }
  }
}
