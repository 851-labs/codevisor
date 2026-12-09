import CodevisorCore
import SwiftUI

struct CloudConnectedAgentsSettings: View {
  private let cloud: CloudAccountController
  @State private var listing: CloudConnectedAgents?
  @State private var failure: String?
  @State private var disconnecting: CloudConnectedAgent?

  init(cloud: CloudAccountController) { self.cloud = cloud }

  var body: some View {
    Form {
      if let mcpURL = listing?.mcpURL {
        Section {
          LabeledContent("MCP URL") {
            CopyableValue(value: mcpURL)
          }
        } footer: {
          Text("Add it to Claude, ChatGPT, or any MCP client.")
        }
      }
      Section {
        agents
      } footer: {
        Text(
          "Agents you allowed to use your Codevisor account, like Claude. They can use your machines until you disconnect them."
        )
      }
    }
    .formStyle(.grouped)
    .navigationTitle("Connected Agents")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .task { await load() }
    .confirmationDialog(
      disconnectTitle,
      isPresented: isConfirming,
      titleVisibility: .visible,
      presenting: disconnecting
    ) { agent in
      Button("Disconnect", role: .destructive) { Task { await disconnect(agent) } }
    } message: { _ in
      Text("It stops working right away. To use it again, add Codevisor to it and allow it again.")
    }
  }

  @ViewBuilder
  private var agents: some View {
    if let failure {
      Text(failure).foregroundStyle(.red)
    }
    if let listing {
      if listing.apps.isEmpty {
        Text("No agents are connected.").foregroundStyle(.secondary)
      }
      ForEach(listing.apps) { agent in row(agent) }
    } else if failure == nil {
      ProgressView()
    }
  }

  private func row(_ agent: CloudConnectedAgent) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 2) {
        Text(agent.name)
        if let connected = agent.connectedDate {
          Text("Connected \(connected, format: .relative(presentation: .named))")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
      Spacer()
      ConfirmingDestructiveButton("Disconnect…") { disconnecting = agent }
    }
  }

  private var disconnectTitle: String {
    "Disconnect \(disconnecting?.name ?? "this agent")?"
  }

  private var isConfirming: Binding<Bool> {
    Binding(get: { disconnecting != nil }, set: { if !$0 { disconnecting = nil } })
  }

  private func load() async {
    do {
      listing = try await cloud.connectedAgents()
      failure = nil
    } catch {
      failure = "Couldn’t load connected agents: \(error.localizedDescription)"
    }
  }

  private func disconnect(_ agent: CloudConnectedAgent) async {
    do {
      try await cloud.disconnectAgent(agent)
      listing?.apps.removeAll { $0.id == agent.id }
      failure = nil
    } catch {
      failure = "Couldn’t disconnect \(agent.name): \(error.localizedDescription)"
    }
  }
}
