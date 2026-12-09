import CodevisorCore
import SwiftUI

public struct SandboxEnableScreen: View {
  private static let opticalCenter = 0.4

  let model: SandboxSettingsModel
  let client: any SandboxClienting
  @State private var isEnabling = false

  public init(model: SandboxSettingsModel, client: any SandboxClienting) {
    self.model = model
    self.client = client
  }

  public var body: some View {
    GeometryReader { proxy in
      content
        .fixedSize(horizontal: false, vertical: true)
        .position(x: proxy.size.width / 2, y: proxy.size.height * Self.opticalCenter)
    }
  }

  private var content: some View {
    ContentUnavailableView {
      Label("Sandboxes", systemImage: "shippingbox")
    } description: {
      Text(SandboxSettingsModel.statement)
    } actions: {
      Button(isEnabling ? "Enabling…" : "Enable Sandboxes", action: enable)
        .buttonStyle(.borderedProminent)
        .disabled(isEnabling)
    }
  }

  private func enable() {
    isEnabling = true
    Task {
      await model.enable(using: client)
      isEnabling = false
    }
  }
}
