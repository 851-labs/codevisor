import CodevisorCore
import SwiftUI

public struct SandboxEnablement: ViewModifier {
  @Environment(AppEnvironment.self) private var environment

  public init() {}

  public func body(content: Content) -> some View {
    content.task(id: environment.cloud.sandboxClient != nil) {
      guard let client = environment.cloud.sandboxClient else { return }
      await environment.sandboxSettings.loadConsent(from: client)
      await environment.cloudArchives.refresh()
    }
  }
}
