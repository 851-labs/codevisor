import Foundation

public enum FeatureFlag: String, CaseIterable, Identifiable, Sendable {
  case developerMode
  case sentryPlugin

  public var id: String { rawValue }

  public var preferenceKey: String { "featureFlags.\(rawValue)" }

  public var title: String {
    switch self {
    case .developerMode: "Developer Mode"
    case .sentryPlugin: "Sentry Plugin"
    }
  }

  public var detail: String {
    switch self {
    case .developerMode: "Adds a Developer section to the command palette with tools such as the debug overlay."
    case .sentryPlugin:
      "Shows Sentry in Browse Plugins on all your devices, in place of Sentry's own MCP server. You sign in with Sentry."
    }
  }

  @MainActor
  public var isEnabled: Bool {
    ClientPreferences.shared.value(forKey: preferenceKey, default: false)
  }
}
