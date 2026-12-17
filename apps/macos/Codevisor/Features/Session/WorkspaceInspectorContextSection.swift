import ACPKit
import CodevisorClient
import CodevisorCore
import CodevisorUI
import SwiftUI

struct WorkspaceInspectorContextSection: View {
  let context: ServerSessionContext?
  let usage: SessionUsage?
  @Binding var isExpanded: Bool

  var body: some View {
    if WorkspaceInspectorContextRows.hasContext(context, usage: usage) {
      WorkspaceInspectorCard(title: "Context", isExpanded: $isExpanded) {
        WorkspaceInspectorContextRows(context: context, usage: usage)
      }
    }
  }
}
