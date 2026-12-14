import ActivityKit
import CodevisorCallActivity
import SwiftUI
import WidgetKit

struct VoiceCallActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: VoiceCallActivityAttributes.self) { context in
      VoiceCallActivityBanner(attributes: context.attributes, state: context.state)
        .activityBackgroundTint(.black.opacity(0.75))
        .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          VoiceCallActivityAvatar(mascot: context.attributes.mascot, size: 52)
            .padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.center) {
          VoiceCallActivitySummary(botName: context.attributes.botName, state: context.state)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VoiceCallActivityButtons(isMuted: context.state.isMuted)
        }
      } compactLeading: {
        VoiceCallActivityAvatar(mascot: context.attributes.mascot, size: 24)
      } compactTrailing: {
        VoiceCallActivityClock(liveSince: context.state.liveSince, alignment: .trailing)
      } minimal: {
        VoiceCallActivityAvatar(mascot: context.attributes.mascot, size: 22)
      }
      .keylineTint(.green)
    }
  }
}
