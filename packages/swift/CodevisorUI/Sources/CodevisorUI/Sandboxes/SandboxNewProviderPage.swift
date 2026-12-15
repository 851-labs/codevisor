import CodevisorCore
import SwiftUI

struct SandboxNewProviderPage: View {
  let vendor: ServerSandboxVendor
  let model: SandboxSettingsModel
  let client: any SandboxClienting
  let onAdded: (ServerSandboxProvider) -> Void
  @State private var draft: SandboxProviderDraft
  @State private var isAdding = false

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
      title: "Set Up \(vendor.displayName)", subtitle: vendor.setupInstructions, actionTitle: "Add Provider",
      canAct: draft.canSave, isBusy: isAdding, errorMessage: model.error(outside: draft.shownFields.map(\.key)),
      onAction: add
    ) {
      SandboxProviderFields(draft: $draft, vendor: vendor, model: model)
    }
    .onAppear { model.errorMessage = nil }
  }

  private func add() {
    isAdding = true
    Task {
      let outcome = await model.save(draft, using: client)
      isAdding = false
      switch outcome {
      case let .saved(provider): onAdded(provider)
      case let .choose(field): draft.offer(field)
      case .failed: break
      }
    }
  }
}
