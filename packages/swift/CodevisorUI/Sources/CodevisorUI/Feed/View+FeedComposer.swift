import CodevisorCore
import SwiftUI

extension View {
  func feedComposer(_ composing: Binding<FeedDraft?>, posted: @escaping (ServerFeedPost) -> Void) -> some View {
    #if os(macOS)
      background {
        FeedComposeOverlay(composing: composing, posted: posted)
          .frame(width: 0, height: 0)
          .accessibilityHidden(true)
      }
    #else
      sheet(item: composing) { draft in
        FeedComposeSheet(
          editor: FeedEditor(draft: draft), close: { composing.wrappedValue = nil }, posted: posted)
      }
    #endif
  }
}
