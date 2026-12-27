import CodevisorCore
import CodevisorUI
import SwiftUI

struct SandboxProviderSections: View {
  let model: SandboxSettingsModel
  @Binding var sheet: SandboxSettingsSheet?
  @Binding var deleting: ServerSandboxProvider?
  let onOpen: (ServerSandboxProfile) -> Void

  var body: some View {
    if !model.backupFailures.isEmpty {
      Section("Chat Backups") {
        ForEach(model.backupFailures) { sandbox in
          Label {
            VStack(alignment: .leading, spacing: 4) {
              Text(sandbox.name)
              Text(sandbox.backupError ?? "").font(.callout).foregroundStyle(.secondary)
            }
          } icon: {
            Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
          }
        }
      }
    }
    ForEach(model.providers) { provider in
      SandboxProviderSection(
        provider: provider, model: model, sheet: $sheet, onDelete: { deleting = provider }, row: row)
    }
    if !model.profilesWithoutProvider.isEmpty {
      Section("Other Profiles") {
        ForEach(model.profilesWithoutProvider, content: row)
      }
    }
  }

  private func row(_ profile: ServerSandboxProfile) -> some View {
    Button {
      onOpen(profile)
    } label: {
      SandboxProfileListRow(profile: profile)
    }
    .buttonStyle(.plain)
  }
}
