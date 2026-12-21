import CodevisorCore
import SwiftUI

struct SandboxAdvancedFields<Row: View, Footer: View>: View {
  let fields: [ServerSandboxField]
  let draft: SandboxFieldDraft
  let refusedKey: String?
  @ViewBuilder let row: (ServerSandboxField) -> Row
  @ViewBuilder let footer: () -> Footer
  @State private var expanded = false

  var body: some View {
    Section {
      if expanded {
        ForEach(fields, content: row)
        if fields.contains(where: { $0.supportsImageInstall == true }) {
          SandboxImageInstallStep()
        }
      }
    } header: {
      if !fields.isEmpty {
        SettingsDisclosureRow(isExpanded: $expanded, chevronEdge: .trailing) {
          Text("Advanced").foregroundStyle(.primary)
          if !expanded, !custom.isEmpty {
            Text(custom.map(\.label).joined(separator: ", "))
              .foregroundStyle(.secondary)
              .fontWeight(.regular)
              .lineLimit(1)
          }
        } content: {
          EmptyView()
        }
        .textCase(nil)
      }
    } footer: {
      footer()
    }
    .onAppear {
      if !custom.isEmpty { expanded = true }
    }
    .onChange(of: refusedKey, initial: true) {
      if fields.contains(where: { $0.key == refusedKey }) { expanded = true }
    }
  }

  private var custom: [ServerSandboxField] { draft.customFields(in: fields) }
}
