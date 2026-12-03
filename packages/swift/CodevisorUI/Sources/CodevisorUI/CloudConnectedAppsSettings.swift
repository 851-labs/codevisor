import CodevisorCore
import SwiftUI

struct CloudConnectedAppsSettings: View {
  private let cloud: CloudAccountController
  @State private var apps: [CloudConnectedApp]?
  @State private var failure: String?
  @State private var disconnecting: CloudConnectedApp?

  init(cloud: CloudAccountController) { self.cloud = cloud }

  var body: some View {
    Form {
      Section {
        listing
      } footer: {
        Text(
          "Apps you allowed to use your Codevisor account, like Claude. They can use your machines until you disconnect them."
        )
      }
    }
    .formStyle(.grouped)
    .navigationTitle("Connected Apps")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .task { await load() }
    .confirmationDialog(
      disconnectTitle,
      isPresented: isConfirming,
      titleVisibility: .visible,
      presenting: disconnecting
    ) { app in
      Button("Disconnect", role: .destructive) { Task { await disconnect(app) } }
    } message: { _ in
      Text("It stops working right away. To use it again, add Codevisor to it and allow it again.")
    }
  }

  @ViewBuilder
  private var listing: some View {
    if let failure {
      Text(failure).foregroundStyle(.red)
    }
    if let apps {
      if apps.isEmpty {
        Text("No apps are connected.").foregroundStyle(.secondary)
      }
      ForEach(apps) { app in row(app) }
    } else if failure == nil {
      ProgressView()
    }
  }

  private func row(_ app: CloudConnectedApp) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 2) {
        Text(app.name)
        if let connected = app.connectedDate {
          Text("Connected \(connected, format: .relative(presentation: .named))")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
      Spacer()
      ConfirmingDestructiveButton("Disconnect…") { disconnecting = app }
    }
  }

  private var disconnectTitle: String {
    "Disconnect \(disconnecting?.name ?? "this app")?"
  }

  private var isConfirming: Binding<Bool> {
    Binding(get: { disconnecting != nil }, set: { if !$0 { disconnecting = nil } })
  }

  private func load() async {
    do {
      apps = try await cloud.connectedApps()
      failure = nil
    } catch {
      failure = "Couldn’t load connected apps: \(error.localizedDescription)"
    }
  }

  private func disconnect(_ app: CloudConnectedApp) async {
    do {
      try await cloud.disconnectApp(app)
      apps?.removeAll { $0.id == app.id }
      failure = nil
    } catch {
      failure = "Couldn’t disconnect \(app.name): \(error.localizedDescription)"
    }
  }
}
