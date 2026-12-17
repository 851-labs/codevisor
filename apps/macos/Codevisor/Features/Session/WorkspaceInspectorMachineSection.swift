import CodevisorClient
import CodevisorUI
import SwiftUI

struct WorkspaceInspectorMachineSection: View {
  let stats: ServerMachineStats
  let connection: MachineConnectionPresentation?
  let latencyMilliseconds: Double?
  @Binding var isExpanded: Bool

  var body: some View {
    WorkspaceInspectorCard(title: "Stats", isExpanded: $isExpanded) {
      WorkspaceInspectorMachineRows(stats: stats, connection: connection, latencyMilliseconds: latencyMilliseconds)
    }
  }
}
