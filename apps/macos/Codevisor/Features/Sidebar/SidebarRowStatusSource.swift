import CodevisorCore
import CodevisorUI
import Foundation

@MainActor
struct SidebarRowStatusSource {
  let environment: AppEnvironment
  let store: SessionStore?

  func status(of item: WorkspaceSidebarItem) -> SidebarRowStatus? {
    let list = environment.projectList
    let main = list.mainChat(of: item)
    let owned = main.map { list.sessionEntry($0.id, serverId: $0.serverId).ownedChats } ?? []
    return SidebarRowStatuses.status(
      of: item, mainChat: main, ownedChats: owned, activity: activity(of:), chatless: { terminalActivity(of: item) })
  }

  func status(of chat: ChatSession) -> SidebarRowStatus? {
    SidebarRowStatuses.status(of: chat, among: environment.projectList.sessions, activity: activity(of:))
  }

  private func activity(of chat: ChatSession) -> SidebarChatActivity {
    SidebarChatActivity(session: chat, isWorking: isWorking(chat), isSettingUp: store?.isSettingUp(chat) == true)
  }

  private func isWorking(_ chat: ChatSession) -> Bool {
    store?.isInProgress(chat) ?? (chat.sidebarState == .inProgress)
  }

  private func terminalActivity(of item: WorkspaceSidebarItem) -> SidebarChatActivity? {
    let workspace = environment.navigationStore.workspaceEntries.entry(item.id).workspace
    guard workspace?.allPanes.contains(where: { $0.terminalAgentStatus == .working }) == true else { return nil }
    return SidebarChatActivity(isWorking: true)
  }
}
