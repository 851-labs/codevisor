import Foundation

public enum FeatureFlag: String, CaseIterable, Identifiable, Sendable {
  case connectedAgents
  case developerMode
  case feed
  case iosDistribution
  case sentryIntegrationPlugin
  case voice

  public var id: String { rawValue }

  public var preferenceKey: String { "featureFlags.\(rawValue)" }

  public var title: String {
    switch self {
    case .connectedAgents: "Connected Agents"
    case .developerMode: "Developer Mode"
    case .feed: "Feed"
    case .iosDistribution: "iOS Distribution"
    case .sentryIntegrationPlugin: "Sentry Integration Plugin"
    case .voice: "Voice"
    }
  }

  public var detail: String {
    switch self {
    case .connectedAgents:
      "Adds Connected Agents to Account settings, with the MCP URL to add Codevisor to Claude, ChatGPT or any MCP client and the agents you've connected."
    case .developerMode: "Adds a Developer section to the command palette with tools such as the debug overlay."
    case .feed:
      "Adds a Feed where your agents and bots post short updates with screenshots and videos, and you can reply, like and @mention them."
    case .iosDistribution:
      "Let project chats run build scripts and sign iPhone apps using Xcode on this Mac. Download uploads a private copy to Codevisor Cloud for 15 minutes. Requires an Apple Developer Program team."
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
