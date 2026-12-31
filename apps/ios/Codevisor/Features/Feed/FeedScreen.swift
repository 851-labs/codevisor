import CodevisorCore
import CodevisorUI
import SwiftUI

struct FeedScreen: View {
  let open: (FeedThreadTarget) -> Void

  var body: some View {
    FeedTimelineView(open: open)
      .modifier(FeedLightboxHost())
      .navigationTitle("Feed")
      .navigationBarTitleDisplayMode(.inline)
  }
}
