import CodevisorCore
import CodevisorUI
import SwiftUI

struct ProjectsSettingsScreen: View {
  @Environment(AppEnvironment.self) private var environment
  @State private var addingOnMachine: AddTarget?

  private struct AddTarget: Identifiable {
    let id: String
  }

  private var groups: [ProjectGroup] {
    environment.projectList.fleetActiveProjectGroups.sorted {
      let order = $0.name.localizedStandardCompare($1.name)
      return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
    }
  }

  private var readyMachines: [CodevisorMachine] {
    environment.machines.chatMachines.filter {
      !$0.isLocal && environment.machines.availability(for: $0.id) == .ready
    }
  }

  private var storageMachines: [CodevisorMachine] {
    readyMachines.filter { environment.machines.sandboxProfile(forMachineId: $0.id) == nil }
  }

  var body: some View {
    List {
      Section {
        ForEach(groups) { ProjectSettingsRow(group: $0) }
        if groups.isEmpty && !storageMachines.isEmpty {
          Text("No Projects").foregroundStyle(.secondary)
        }
      }
      StorageSection(machines: storageMachines)
    }
    .overlay {
      if groups.isEmpty && storageMachines.isEmpty {
        ContentUnavailableView {
          Label("No Projects", systemImage: EntitySystemSymbol.project)
        } description: {
          Text("Projects you add on any machine appear here.")
        }
      }
    }
    .animation(.default, value: groups.map(\.id))
    .navigationTitle("Projects")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar { addToolbarItem }
    .refreshable { await refresh() }
    .task(id: readyMachines.map(\.id)) { await refresh() }
    .sheet(item: $addingOnMachine) { target in
      ManageProjectsSheet(serverId: target.id, onDeleted: { _ in })
    }
  }

  @ToolbarContentBuilder
  private var addToolbarItem: some ToolbarContent {
    ToolbarItem(placement: .primaryAction) {
      if readyMachines.count > 1 {
        Menu {
          Section("Add a Project on") {
            ForEach(readyMachines, id: \.id) { machine in
              Button(machine.name, systemImage: machine.icon.systemImage) {
                addingOnMachine = AddTarget(id: machine.id)
              }
            }
          }
        } label: {
          Label("Add Project", systemImage: "plus")
        }
      } else {
        Button("Add Project", systemImage: "plus") {
          if let machine = readyMachines.first { addingOnMachine = AddTarget(id: machine.id) }
        }
        .disabled(readyMachines.isEmpty)
      }
    }
  }

  private func refresh() async {
    let machines = readyMachines.map(\.id)
    let projectList = environment.projectList
    await withTaskGroup(of: Void.self) { tasks in
      for serverId in machines {
        let client = environment.machines.client(for: serverId)
        tasks.addTask {
          await projectList.refreshFromServer(serverId: serverId, client: client)
        }
      }
    }
  }
}

#if DEBUG
  #Preview("Projects") {
    NavigationStack {
      ProjectsSettingsScreen()
    }
    .environment(AppEnvironment.preview(seedProjects: ProjectSettingsPreviewData.projects, seedSessions: []))
  }
#endif
