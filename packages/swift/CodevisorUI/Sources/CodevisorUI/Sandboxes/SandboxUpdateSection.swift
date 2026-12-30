import CodevisorCore
import SwiftUI

public struct SandboxUpdateSection: View {
  private let center: UpdateCenter
  @State private var details: SandboxUpdateGroup?
  @State private var checking = true

  public init(center: UpdateCenter) {
    self.center = center
  }

  public var body: some View {
    let groups = center.sandboxGroups
    if !groups.isEmpty {
      Section {
        ForEach(groups) { group in
          row(group)
        }
      } header: {
        Text("Sandboxes").textCase(nil)
      }
      .task(id: groups.flatMap(\.machineIds)) {
        await checkVersions()
      }
      .alert(item: $details) { detailsAlert($0) }
    }
  }

  private func checkVersions(in provider: SandboxUpdateGroup.ID? = nil) async {
    checking = true
    await center.checkNewSandboxes(in: provider)
    if !Task.isCancelled { checking = false }
  }

  private func detailsAlert(_ group: SandboxUpdateGroup) -> Alert {
    let failures = group.failures.map { "\($0.machineName) · \($0.detailText)" }
    guard group.hasUncheckedServers else {
      return Alert(
        title: Text("Sandbox updates failed"),
        message: Text(failures.joined(separator: "\n\n")),
        dismissButton: .default(Text("Done")))
    }
    let checks = group.uncheckedServers.map { server in
      let reason = server.versionCheckError ?? "No version received."
      return "\(server.machineName) · \(reason)"
    }
    return Alert(
      title: Text("Couldn’t check all versions"),
      message: Text((failures + checks).joined(separator: "\n\n")),
      primaryButton: .default(Text("Check Again")) { Task { await checkVersions(in: group.id) } },
      secondaryButton: .cancel())
  }

  private func row(_ group: SandboxUpdateGroup) -> some View {
    HStack(spacing: 12) {
      CodevisorSymbol.sandboxVendor(group.id.vendor)
        .foregroundStyle(.secondary)
        .frame(width: 20)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(group.title)
        Text(isChecking(group) ? "Checking for updates…" : group.detailText)
          .font(.callout)
          .foregroundStyle(group.failures.isEmpty ? AnyShapeStyle(.secondary) : AnyShapeStyle(.red))
      }
      Spacer(minLength: 8)
      actions(group)
    }
    .padding(.vertical, 2)
  }

  private func isChecking(_ group: SandboxUpdateGroup) -> Bool {
    group.hasUncheckedServers && (checking || center.isRefreshing)
  }

  @ViewBuilder
  private func actions(_ group: SandboxUpdateGroup) -> some View {
    if group.isUpdating || isChecking(group) {
      ProgressView().controlSize(.small)
    } else {
      if !group.failures.isEmpty || group.hasUncheckedServers {
        Button("Details…") { details = group }
          .buttonStyle(.borderless)
      }
      if group.updateAvailable {
        Button(group.failures.isEmpty ? "Update" : "Try Again") {
          Task { await center.updateSandboxes(in: group.id) }
        }
        .disabled(center.hasUpdateInFlight || center.isRefreshing)
        .accessibilityHint("Updates Codevisor on running \(group.title) sandboxes")
      } else if group.failures.isEmpty && !group.hasUncheckedServers {
        Image(systemName: "checkmark.circle")
          .foregroundStyle(.secondary)
          .accessibilityLabel("Up to date")
      }
    }
  }
}
