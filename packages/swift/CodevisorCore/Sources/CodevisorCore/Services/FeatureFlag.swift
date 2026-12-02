import Foundation

public enum FeatureFlag: String, CaseIterable, Identifiable, Sendable {
  case developerMode
  case sentryPlugin
  case sentryIntegrationPlugin

  public var id: String { rawValue }

  public var preferenceKey: String { "featureFlags.\(rawValue)" }

  public var title: String {
    switch self {
    case .developerMode: "Developer Mode"
    case .sentryPlugin: "Sentry Plugin"
    case .sentryIntegrationPlugin: "Sentry Integration Plugin"
    }
  }

  public var detail: String {
    switch self {
    case .developerMode: "Adds a Developer section to the command palette with tools such as the debug overlay."
    case .sentryPlugin:
      "Shows Sentry in Browse Plugins on all your devices, in place of Sentry's own MCP server. You sign in with Sentry."
    case .sentryIntegrationPlugin:
      "Shows the unreleased Sentry plugin that gets instant events from Sentry organizations that installed the Codevisor integration, in place of the Sentry plugin that checks Sentry every 30 seconds."
    }
  }

  @MainActor
  public var isEnabled: Bool {
    ClientPreferences.shared.value(forKey: preferenceKey, default: false)
  }
}
