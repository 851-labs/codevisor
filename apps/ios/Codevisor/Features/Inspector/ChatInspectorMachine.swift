import CodevisorCore
import CodevisorUI
import ScreenSharingPane
import SwiftUI

struct ChatInspectorMachine: View {
  let subject: ChatInspectorSubject
  let isActive: Bool
  let openDesktop: (ScreenSharingPaneModel) -> Void
  @State private var model = WorkspaceInspectorMachineModel()

  private var serverId: String { subject.serverId }

  private var connection: MachineConnectionPresentation? {
    subject.environment.machines.machine(for: serverId).map {
      MachineConnectionPresentation($0, environment: subject.environment)
    }
  }

  var body: some View {
    List {
      if subject.supportsDesktop {
        Section("Desktop") {
          if let desktop = ScreenSharingDesktops.shared.model(
            for: serverId, seedDisplayId: nil, environment: subject.environment)
          {
            ScreenSharingDesktopPreview(model: desktop, isActive: isActive) { openDesktop(desktop) }
              .id(ObjectIdentifier(desktop))
              .listRowInsets(EdgeInsets())
          } else {
            Text("Desktop unavailable").foregroundStyle(.secondary)
          }
        }
      }
      Section("Stats") {
        if let stats = model.stats(for: serverId) {
          WorkspaceInspectorMachineRows(
            stats: stats, connection: connection, latencyMilliseconds: model.latency(for: serverId))
        } else {
          Text("Waiting for machine stats…").foregroundStyle(.secondary)
        }
      }
    }
    .task(whileActive: isActive) { await model.poll(serverId: serverId, client: subject.client) }
  }
}
