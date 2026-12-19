import CodevisorCore
import SwiftUI

struct SandboxAdvancedFields<Row: View>: View {
  let fields: [ServerSandboxField]
  let draft: SandboxFieldDraft
  let refusedKey: String?
  @ViewBuilder let row: (ServerSandboxField) -> Row
  @State private var expanded = false

  var body: some View {
    if !fields.isEmpty {
      SettingsDisclosureRows(isExpanded: $expanded, chevronEdge: .trailing) {
        HStack {
          Text("Advanced").foregroundStyle(.primary)
          if !expanded, !custom.isEmpty {
            Spacer()
            Text(custom.map(\.label).joined(separator: ", "))
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }
      } content: {
        ForEach(fields, content: row)
      }
      .onAppear {
        if !custom.isEmpty { expanded = true }
      }
      .onChange(of: refusedKey, initial: true) {
        if fields.contains(where: { $0.key == refusedKey }) { expanded = true }
      }
    }
  }

  private var custom: [ServerSandboxField] { draft.customFields(in: fields) }
}
