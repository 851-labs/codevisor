import CodevisorCore
import SwiftUI

struct SandboxNewProviderPage: View {
  let vendor: ServerSandboxVendor
  let model: SandboxSettingsModel
  let client: any SandboxClienting
  let onAdded: (ServerSandboxProvider) -> Void
  @State private var draft: SandboxProviderDraft
  @State private var status: String?

  init(
    vendor: ServerSandboxVendor,
    model: SandboxSettingsModel,
    client: any SandboxClienting,
    onAdded: @escaping (ServerSandboxProvider) -> Void
  ) {
    self.vendor = vendor
    self.model = model
    self.client = client
    self.onAdded = onAdded
    _draft = State(initialValue: SandboxProviderDraft(vendor: vendor))
  }

  var body: some View {
    SandboxSettingsForm(
      title: "Set Up \(vendor.displayName)", actionTitle: "Add Provider",
      canAct: draft.canSave, status: status, errorMessage: model.error(outside: draft.shownFields.map(\.key)),
      onAction: add
    ) {
      SandboxProviderFields(draft: $draft, vendor: vendor, model: model)
      if model.showsStatement(for: vendor.id) { SandboxStatement() }
    }
    .onAppear { model.errorMessage = nil }
  }

  private func add() {
    status = "Adding…"
    Task {
      let outcome = await model.save(draft, using: client)
      status = nil
      switch outcome {
      case let .saved(provider): onAdded(provider)
      case let .choose(field): draft.offer(field)
      case .failed: break
      }
    }
  }
}
