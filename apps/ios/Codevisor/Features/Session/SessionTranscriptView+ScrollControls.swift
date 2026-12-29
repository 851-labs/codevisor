import CodevisorCore
import CodevisorUI
import SwiftUI
import TranscriptKit

extension SessionTranscriptView {
  var visibleEarlierHistoryCollapse: TranscriptEarlierHistoryCollapse? {
    composerExpanded ? nil : earlierHistoryCollapse
  }

  var transcriptScrollControls: some View {
    TranscriptScrollControls(
      earlierHistoryCollapse: visibleEarlierHistoryCollapse,
      disclosure: disclosure,
      showsScrollToBottom: showsScrollToBottom,
      glassNamespace: composerGlassNamespace
    ) {
      followsLatest = true
      scrollCommand.token &+= 1
    }
  }
}
