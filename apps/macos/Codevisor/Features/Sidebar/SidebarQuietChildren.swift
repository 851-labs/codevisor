import CodevisorCore
import CodevisorUI

enum SidebarQuietChildren {
  static func current(in environment: AppEnvironment) -> QuietChildren {
    let entries = environment.navigationStore.workspaceEntries
    return QuietChildren(entries.sidebar + entries.archived)
  }
}
