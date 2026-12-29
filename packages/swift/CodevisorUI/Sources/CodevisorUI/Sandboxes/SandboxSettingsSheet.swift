import CodevisorCore
import SwiftUI

public enum SandboxSettingsSheet: Identifiable, Equatable {
  case newProvider
  case editProvider(ServerSandboxProvider)
  case newProfile(ServerSandboxProvider)
  case signIn(CloudSandboxHarness)
  #if os(iOS)
    case integration(Integration)

    public enum Integration: String {
      case plugin = "Add Plugin"
      case github = "GitHub"
      case project = "Add Project"
    }
  #endif

  public var id: String {
    switch self {
    case .newProvider: "new provider"
    case let .editProvider(provider): "edit provider \(provider.id)"
    case let .newProfile(provider): "new profile \(provider.id)"
    case let .signIn(harness): "sign in \(harness.rawValue)"
    #if os(iOS)
      case let .integration(setup): "integration \(setup.rawValue)"
    #endif
    }
  }
}
