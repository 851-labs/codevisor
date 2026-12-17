import CodevisorClient
import CodevisorCore
import CodevisorUI
import SwiftUI

struct WorkspaceInspectorUsageSection: View {
  let limits: ServerHarnessUsageLimits
  @Binding var isExpanded: Bool

  var body: some View {
    WorkspaceInspectorCard(title: "Usage", isExpanded: $isExpanded) {
      WorkspaceInspectorUsageRows(limits: limits)
    }
  }
}
