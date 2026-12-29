import ACPKit
import CodevisorCore
import SwiftUI

public struct IOSBuildCard: View {
  let build: IOSBuild
  let expires: Date
  let sessionId: UUID
  let buildId: UUID
  let machineId: String
  let inBotConversation: Bool

  @Environment(AppEnvironment.self) private var environment
  @Environment(\.transcriptInvalidateRowMeasurement) private var invalidateRowMeasurement
  @ClientPreference(FeatureFlag.iosDistribution.preferenceKey, default: false) private var enabled
  @State private var state: DownloadState = .idle

  private enum DownloadState: Equatable {
    case idle
    case preparing
    case failed(String)
    case expired
  }

  public init?(build: IOSBuild, sessionId: UUID, machineId: String, inBotConversation: Bool) {
    guard let buildId = UUID(uuidString: build.buildId) else { return nil }
    self.build = build
    expires = Date(timeIntervalSince1970: build.expiresAt / 1000)
    self.sessionId = sessionId
    self.buildId = buildId
    self.machineId = machineId
    self.inBotConversation = inBotConversation
  }

  public var body: some View {
    if enabled {
      TranscriptActionCard(
        name: build.title, summary: summary, inBotConversation: inBotConversation,
        icon: AnyView(IOSBuildIcon(png: build.iconPNGBase64)),
        accessory: accessory, perform: download
      )
      .onChange(of: state) { _, _ in invalidateRowMeasurement?() }
      .task(id: expires) {
        let remaining = expires.timeIntervalSinceNow
        if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
        if !Task.isCancelled { state = .expired }
      }
    }
  }

  private var summary: String {
    switch state {
    case .idle: build.versionLabel
    case .preparing: "Preparing download…"
    case let .failed(message): message
    case .expired: "Build expired. Ask for a new build."
    }
  }

  private var accessory: PluginSetupCardAccessory.State {
    switch state {
    case .idle: .action("Download", isEnabled: true)
    case .preparing: .working
    case .failed: .action("Retry", isEnabled: true)
    case .expired: .unavailable
    }
  }

  private func download() {
    guard state != .preparing, state != .expired else { return }
    guard expires > Date() else {
      state = .expired
      return
    }
    state = .preparing
    Task {
      do {
        let client = environment.machines.client(for: machineId)
        let url = try await client.downloadIOSBuild(sessionId: sessionId, buildId: buildId)
        guard enabled, state == .preparing else { return }
        state = await openDownload(url) ? .idle : .failed("Couldn’t open the download.")
      } catch let CodevisorServerClientError.httpStatus(status, _) where status == 404 || status == 410 {
        state = .expired
      } catch {
        if state != .expired { state = .failed(error.localizedDescription) }
      }
    }
  }

  private func openDownload(_ url: URL) async -> Bool {
    #if os(iOS)
      await UIApplication.shared.open(url)
    #else
      NSWorkspace.shared.open(url.deletingLastPathComponent().appendingPathComponent("app.ipa"))
    #endif
  }
}
