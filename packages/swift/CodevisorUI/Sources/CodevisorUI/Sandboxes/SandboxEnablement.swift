import CodevisorCore
import SwiftUI

public struct SandboxEnablement: ViewModifier {
  @Environment(AppEnvironment.self) private var environment

  public init() {}

  public func body(content: Content) -> some View {
    content
      .task(id: environment.cloud.sandboxClient != nil) {
        guard let client = environment.cloud.sandboxClient else { return }
        await environment.sandboxSettings.loadConsent(from: client)
        await environment.cloudArchives.refresh()
      }
      .task(id: environment.sandboxSettings.consent?.agreed == true && environment.cloud.sandboxClient != nil) {
        guard let client = environment.cloud.sandboxClient, environment.sandboxSettings.consent?.agreed == true else {
          environment.machines.sandboxSignIns.reset()
          return
        }
        await environment.machines.sandboxSignIns.refresh(using: client)
        await environment.refreshSandboxProjects()
      }
  }
}
