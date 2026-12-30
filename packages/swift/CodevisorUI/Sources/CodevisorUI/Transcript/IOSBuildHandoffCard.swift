#if os(macOS)
  import ACPKit
  import SwiftUI

  struct IOSBuildHandoffCard: View {
    let build: IOSBuild
    let inBotConversation: Bool

    var body: some View {
      TranscriptActionCard(
        name: "\(build.title) \(build.versionLabel)", summary: "Open Codevisor on your iPhone to download.",
        inBotConversation: inBotConversation, icon: AnyView(IOSBuildIcon(png: build.iconPNGBase64)),
        accessory: .symbol("iphone"), perform: {})
    }
  }
#endif
