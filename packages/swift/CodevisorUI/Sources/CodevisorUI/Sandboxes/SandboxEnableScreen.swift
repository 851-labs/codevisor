import CodevisorCore
import SwiftUI

public struct SandboxEnableScreen: View {
  private static let opticalCenter = 0.4

  let model: SandboxSettingsModel
  let client: any SandboxClienting
  @Environment(AppEnvironment.self) private var environment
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
    VStack(spacing: 20) {
      PluginSheetHeader(title: "Sandboxes", subtitle: SandboxSettingsModel.statement, pairsWithCodevisor: false) {
        Image(systemName: "shippingbox.fill")
          .font(.system(size: 28, weight: .semibold))
          .foregroundStyle(.white)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(SettingsSectionIcon.sandboxes.tint.gradient)
      }
      .frame(maxWidth: 360)
      Button(isEnabling ? "Enabling…" : "Continue", action: enable)
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .disabled(isEnabling)
    }
    .padding(.horizontal, 24)
  }

  private func enable() {
    isEnabling = true
    Task {
      await model.enable(using: client)
      await environment.cloudArchives.refresh()
      isEnabling = false
    }
  }
}
