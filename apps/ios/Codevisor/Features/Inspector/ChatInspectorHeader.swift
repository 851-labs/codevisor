import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorHeader: View {
  let name: String
  let pager: TabPager<WorkspaceInspectorTab>
  let compact: Bool

  var body: some View {
    VStack(spacing: 8) {
      Text(name)
        .font(compact ? .headline : .title2.bold())
        .lineLimit(2)
        .multilineTextAlignment(.center)
        .padding(.horizontal)
        .accessibilityAddTraits(.isHeader)
      ChatInspectorTabs(pager: pager)
    }
    .padding(.top, compact ? 0 : 8)
    .padding(.bottom, 4)
  }
}
