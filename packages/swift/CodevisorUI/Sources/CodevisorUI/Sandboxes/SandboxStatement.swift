import CodevisorCore
import SwiftUI

struct SandboxStatement: View {
  var body: some View {
    #if os(macOS)
      Text(SandboxSettingsModel.statement)
        .font(.callout)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    #else
      Section {
      } footer: {
        Text(SandboxSettingsModel.statement)
      }
    #endif
  }
}
