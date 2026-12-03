import Foundation

public enum FeatureFlag: String, CaseIterable, Identifiable, Sendable {
  case developerMode
  case sentryIntegrationPlugin
  case voice

  public var id: String { rawValue }

  public var preferenceKey: String { "featureFlags.\(rawValue)" }

  public var title: String {
    switch self {
    case .developerMode: "Developer Mode"
    case .sentryIntegrationPlugin: "Sentry Integration Plugin"
    case .voice: "Voice"
    }
  }

  public var detail: String {
    switch self {
    case .developerMode: "Adds a Developer section to the command palette with tools such as the debug overlay."
    case .sentryIntegrationPlugin:
      "Shows the unreleased Sentry plugin that gets instant events from Sentry organizations that installed the Codevisor integration, in place of the Sentry plugin that checks Sentry every 30 seconds."
    case .voice:
      "Adds a Voice section to Settings and a call button to bot chats, so you can talk to a bot out loud. Needs your own OpenAI API key."
    }
  }

  @MainActor
  public var isEnabled: Bool {
    ClientPreferences.shared.value(forKey: preferenceKey, default: false)
  }
}
