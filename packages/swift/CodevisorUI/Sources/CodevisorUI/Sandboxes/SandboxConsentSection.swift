import CodevisorCore
import SwiftUI

public struct SandboxConsentSection: View {
  let model: SandboxSettingsModel
  let client: any SandboxClienting
  @State private var isAgreeing = false

  public init(model: SandboxSettingsModel, client: any SandboxClienting) {
    self.model = model
    self.client = client
  }

  public var body: some View {
    if model.consent?.agreed == false, model.providers.contains(where: { model.showsStatement(for: $0.vendor) }) {
      Section {
        Text(SandboxSettingsModel.statement)
        Button(isAgreeing ? "Agreeing…" : "Agree") { agree() }
          .disabled(isAgreeing)
      } header: {
        Text("Your sandboxes are waiting")
      } footer: {
        Text("Until you agree, they keep running, but they won’t pause, wake or be destroyed.")
      }
    }
  }

  private func agree() {
    isAgreeing = true
    Task {
      do {
        try await model.agree(using: client)
      } catch {
        model.errorMessage = ErrorReporter.userFacingMessage(for: error)
      }
      isAgreeing = false
    }
  }
}
