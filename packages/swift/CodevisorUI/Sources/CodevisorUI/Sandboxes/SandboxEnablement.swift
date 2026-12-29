import CodevisorCore
import SwiftUI

public struct SandboxEnablement: ViewModifier {
  @Environment(AppEnvironment.self) private var environment

  public init() {}

  private var isEnabled: Bool {
    environment.sandboxSettings.consent?.agreed == true && environment.cloud.sandboxClient != nil
  }

  public func body(content: Content) -> some View {
    content
      .task(id: environment.cloud.sandboxClient != nil) {
        guard let client = environment.cloud.sandboxClient else { return }
        await environment.sandboxSettings.loadConsent(from: client)
        await environment.cloudArchives.refresh()
      }
      .task(id: isEnabled) {
        guard isEnabled else { return }
        await environment.refreshSandboxProjects()
      }
  }
}
