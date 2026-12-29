import SwiftUI

struct TranscriptActionCard: View {
  let name: String
  let summary: String
  let inBotConversation: Bool
  let icon: AnyView
  let accessory: PluginSetupCardAccessory.State
  let perform: () -> Void

  var body: some View {
    HStack(spacing: 0) {
      content
        .modifier(TranscriptInlineCardSurface(inBotConversation: inBotConversation))
        .frame(maxWidth: TranscriptInlineCardMetrics.maxWidth, alignment: .leading)
      Spacer(minLength: inBotConversation ? TranscriptBubbleMetrics.oppositeSideGap : 0)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(name)
  }

  #if os(iOS)
    private var content: some View {
      PluginSetupCompactRow(
        name: name, summary: summary, icon: icon, accessory: accessory, perform: perform)
    }
  #else
    private var content: some View {
      HStack(alignment: .center, spacing: TranscriptInlineCardMetrics.iconSpacing) {
        icon
        TranscriptInlineCardText(title: name, message: summary)
        Spacer(minLength: 8)
        PluginSetupCardAccessory(state: accessory, perform: perform)
      }
      .padding(ComposerCardStyle.contentPadding)
    }
  #endif
}
