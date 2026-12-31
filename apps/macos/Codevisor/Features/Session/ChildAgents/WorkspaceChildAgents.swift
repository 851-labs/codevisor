import CodevisorCore
import CodevisorUI
import SwiftUI

@MainActor
struct WorkspaceChildAgents {
  let environment: AppEnvironment
  let store: SessionStore
  let commands: WorkspaceRowCommands
  let renameChat: @MainActor (ChatSession) -> Void
  let report: @MainActor (ChildAgentAlert) -> Void
  @SidebarSelectionRef var selection: SidebarSelection?
  var revealRequest: SidebarRevealRequest?

  func parent(of chat: ChatSession) -> WorkspaceInspectorAgent? {
    agents(environment.projectList.parent(of: chat).map { [$0] } ?? []).first
  }

  func children(of chat: ChatSession) -> [WorkspaceInspectorAgent] {
    let started = environment.projectList.children(of: chat)
    let inSetup = environment.machines.sandboxMachineProfiles.agentsInSetup(for: chat, besides: started)
    return agents(started) + inSetup.map { setupRow($0, startedFrom: chat.serverId) }
  }

  func pill(for chat: ChatSession) -> ChildAgentsPillContent? {
    let children = children(of: chat)
    guard let summary = ChildAgentsSummary(children, isWorking: isWorking, harnessId: harnessId) else { return nil }

    return ChildAgentsPillContent(summary: summary, agents: children, store: store)
  }

  private func isWorking(_ agent: WorkspaceInspectorAgent) -> Bool {
    switch agent.details.icon {
    case let .chat(session, _): store.isInProgress(session)
    case .workingTerminal: true
    case .agentInSetup: agent.details.status == .settingUp
    case .workspace: false
    }
  }

  private func harnessId(_ agent: WorkspaceInspectorAgent) -> String? {
    switch agent.details.icon {
    case let .chat(session, _): session.harnessId
    case let .agentInSetup(harnessId): harnessId
    case .workingTerminal, .workspace: nil
    }
  }

  private func agents(_ chats: [ChatSession]) -> [WorkspaceInspectorAgent] {
    guard !chats.isEmpty else { return [] }

    let content = SidebarRowContent(
      environment: environment, store: store, grouping: .flat,
      rowDetails: ClientPreferences.shared.sidebarRowDetails)
    let statuses = SidebarRowStatusSource(environment: environment, store: store)
    return chats.map { chat in
      let status = statuses.status(of: chat)
      if environment.bots.bot(forSession: chat.id, serverId: chat.serverId) != nil {
        return WorkspaceInspectorAgent(
          id: chat.id, details: content.details(for: chat, status: status), lifecycle: .fixed
        ) {
          open(chat)
        }
      }
      if let item = environment.chatHosts.ownWorkspaceItem(of: chat), let listItem = content.listItem(for: item) {
        return workspaceAgent(chat, item: item, listItem: listItem, content: content, status: status)
      }
      return chatAgent(chat, details: content.details(for: chat, status: status))
    }
  }

  private func workspaceAgent(
    _ chat: ChatSession, item: WorkspaceSidebarItem, listItem: SidebarWorkspaceListItem, content: SidebarRowContent,
    status: SidebarRowStatus?
  ) -> WorkspaceInspectorAgent {
    let workspace = listItem.workspace
    let listing = SidebarWorkspaceListing(
      environment: environment, grouping: .flat, pinnedIDs: commands.pinnedIDs, machineOrder: [], projectOrder: [])
    return WorkspaceInspectorAgent(
      id: chat.id,
      details: content.details(
        for: listItem, isPinned: false, headingNamesMachine: false, isQuiet: chat.createdByAgent != nil,
        status: status),
      lifecycle: .active(
        commands.actions(
          for: item, workspace: workspace, isPinned: commands.isPinned(workspace),
          sectionPlacement: WorkspaceSectionPlacement(
            workspace.id, in: listing.tree, membership: environment.workspaceSections.membership),
          isActiveWorkspace: false))
    ) {
      open(listItem, showing: chat)
    }
  }

  private func chatAgent(_ chat: ChatSession, details: WorkspaceRowDetails) -> WorkspaceInspectorAgent {
    let actions = WorkspaceRowActions(
      pin: nil, rename: { renameChat(chat) }, archive: { archive(chat) }, noun: "agent")
    return WorkspaceInspectorAgent(id: chat.id, details: details, lifecycle: .active(actions)) {
      open(chat)
    }
  }

  private func setupRow(_ agent: SandboxAgentInSetup, startedFrom machineId: String) -> WorkspaceInspectorAgent {
    let details = WorkspaceRowDetails(
      name: agent.title, subtitle: agent.detail, status: agent.hasFailed ? .failed : .settingUp,
      showsStatusLabel: agent.hasFailed, icon: .agentInSetup(harnessId: agent.harnessId))
    let removal = WorkspaceRowLifecycle.removable { remove(agent, startedFrom: machineId) }
    return WorkspaceInspectorAgent(
      id: agent.id, details: details, lifecycle: agent.hasFailed ? removal : .fixed, open: nil)
  }

  private func remove(_ agent: SandboxAgentInSetup, startedFrom machineId: String) {
    Task {
      do {
        try await environment.removeFailedSandbox(agent, startedFrom: machineId)
      } catch {
        report(
          ChildAgentAlert(
            title: "Couldn’t remove agent",
            message: "\(agent.title) couldn’t be removed. \(error.localizedDescription)"))
      }
    }
  }

  private func open(_ item: SidebarWorkspaceListItem, showing chat: ChatSession) {
    let workspace = item.workspace
    revealRequest?.rowID = workspace.id
    SidebarWorkspaceNavigator(environment: environment, store: store, selection: $selection)
      .activate(item, tabId: workspace.tabId(containingChat: chat.id))
  }

  private func open(_ chat: ChatSession) {
    selection = store.selectChat(chat)
  }

  private func archive(_ chat: ChatSession) {
    let client = environment.machines.client(for: chat.serverId)
    Task {
      do {
        try await client.archiveAgent(id: chat.id)
      } catch {
        report(
          ChildAgentAlert(
            title: "Couldn’t archive agent",
            message: "\(chat.title) couldn’t be archived. \(error.localizedDescription)"))
      }
    }
  }
}

extension WorkspaceChildAgents: Equatable {
  nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.store === rhs.store && lhs.environment === rhs.environment && lhs.revealRequest === rhs.revealRequest
  }
}
