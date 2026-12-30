import ACPKit
import CodevisorCore
import SwiftUI

public struct IOSBuildCard: View {
  let build: IOSBuild
  let sessionId: UUID
  let machineId: String
  let inBotConversation: Bool

  @ClientPreference(FeatureFlag.iosDistribution.preferenceKey, default: false) private var enabled
  @State private var isExpired = false

  public init(build: IOSBuild, sessionId: UUID, machineId: String, inBotConversation: Bool) {
    self.build = build
    self.sessionId = build.sessionId.flatMap(UUID.init(uuidString:)) ?? sessionId
    self.machineId = build.machineId ?? machineId
    self.inBotConversation = inBotConversation
  }

  public var body: some View {
    if enabled {
      card
        .task(id: expires) {
          let remaining = expires.timeIntervalSinceNow
          if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
          if !Task.isCancelled { isExpired = true }
        }
    }
  }

  private var expires: Date { Date(timeIntervalSince1970: build.expiresAt / 1000) }

  @ViewBuilder
  private var card: some View {
    if isExpired {
      TranscriptActionCard(
        name: build.title, summary: "Build expired. Ask for a new build.", inBotConversation: inBotConversation,
        icon: AnyView(IOSBuildIcon(png: build.iconPNGBase64)), accessory: .unavailable, perform: {})
    } else {
      #if os(iOS)
        IOSBuildDownloadCard(
          build: build, sessionId: sessionId, machineId: machineId, inBotConversation: inBotConversation,
          isExpired: $isExpired)
      #else
        IOSBuildHandoffCard(build: build, inBotConversation: inBotConversation)
      #endif
    }
  }
}
