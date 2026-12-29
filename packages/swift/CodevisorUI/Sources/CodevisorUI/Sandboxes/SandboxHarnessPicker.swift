import CodevisorCore
import SwiftUI

public struct SandboxHarnessPicker: View {
  @Environment(AppEnvironment.self) private var environment
  private let controller: SessionController

  public init(controller: SessionController) {
    self.controller = controller
  }

  public var body: some View {
    let signIns = environment.machines.sandboxSignIns.selected
    if let harness = controller.sandboxHarnessId {
      if signIns.count > 1 {
        Menu {
          Picker("Sandbox agent", selection: selection(harness)) {
            ForEach(signIns) { account in
              Text(HarnessRegistry.displayName(for: account.harnessId)).tag(account.harnessId)
            }
          }
        } label: {
          label(harness)
        }
        .buttonStyle(.plain)
      } else {
        label(harness)
      }
    }
  }

  private func selection(_ harness: String) -> Binding<String> {
    Binding(get: { harness }, set: { controller.selectedHarnessId = $0 })
  }

  private func label(_ harness: String) -> some View {
    HStack(spacing: 5) {
      HarnessGlyph(harnessId: harness, fallbackSymbolName: "cpu")
      Text(HarnessRegistry.displayName(for: harness))
        .lineLimit(1)
    }
  }
}
