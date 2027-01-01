import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorInfo: View {
  let subject: ChatInspectorSubject
  let isActive: Bool
  let select: (WorkspaceInspectorTab) -> Void
  @State private var size = WorkspaceInspectorCheckoutSize()
  @State private var mirrors = WorkspaceInspectorMirrors()
  @State private var subscriptions = ChatPluginSubscriptionsModel()
  @State private var subscriptionRemovalFailed = false
  @State private var remoteTasks: [ServerRemoteExecTask] = []

  var body: some View {
    List {
      details
      if let bot = subject.bot, !bot.record.projects.isEmpty {
        Section("Projects") {
          ForEach(bot.record.projects, id: \.projectId) { project in
            LabeledContent(project.folderName, value: project.branch)
          }
        }
      }
      if !mirrors.mirrors.isEmpty {
        Section("Mirrors") {
          ForEach(mirrors.mirrors) { mirror in
            LabeledContent(mirror.machine.name, value: mirror.state.rawValue.capitalized)
              .swipeActions(allowsFullSwipe: false) {
                Button("Stop Mirroring", role: .destructive) {
                  Task { await mirrors.remove(mirror, workspaceId: subject.workspaceId, client: subject.client) }
                }
              }
          }
        }
      }
      if !subscriptions.events.isEmpty {
        Section("Subscriptions") {
          ForEach(subscriptions.events) { event in
            DisclosureGroup(event.label) {
              Text(event.explained).foregroundStyle(.secondary)
              Button("Remove Subscription", role: .destructive) {
                Task {
                  subscriptionRemovalFailed = !(await subscriptions.remove(event, client: subject.client))
                }
              }
            }
          }
        }
      }
      tasks
      agents
    }
    .alert("Couldn’t Remove Subscription", isPresented: $subscriptionRemovalFailed) {
      Button("OK", role: .cancel) {}
    }
    .task(whileActive: isActive) { await size.keepLoading(workspaceId: subject.workspaceId, client: subject.client) }
    .task(whileActive: isActive) { await mirrors.keepLoading(workspaceId: subject.workspaceId, client: subject.client) }
    .task(whileActive: isActive) { await loadTasks() }
    .task(id: subject.environment.machines.pluginSubscriptionsRevision) {
      await subscriptions.load(sessionId: subject.sessionId, client: subject.client)
    }
  }

  private var details: some View {
    Section("Details") {
      shortcut(.machine, value: subject.machineName)
      shortcut(.harness, value: subject.harnessName)
      if let project = subject.project {
        LabeledContent("Project", value: project.name)
      }
      if let git = subject.git {
        if let branch = SidebarGitLookups.head(of: git) { LabeledContent("Branch", value: branch) }
        if let pr = git.pullRequest { Link("PR #\(pr.number) · \(pr.title)", destination: pr.url) }
      }
      if let name = subject.worktreeName { LabeledContent("Worktree", value: name) }
      if let value = size.formatted(for: subject.workspaceId) { LabeledContent("Size", value: value) }
      if let date = subject.createdAt {
        LabeledContent("Created", value: date.formatted(date: .abbreviated, time: .omitted))
      }
    }
  }

  private func shortcut(_ tab: WorkspaceInspectorTab, value: String) -> some View {
    Button {
      select(tab)
    } label: {
      HStack {
        LabeledContent(tab.title, value: value)
        Image(systemName: "chevron.forward").font(.footnote.bold()).foregroundStyle(.tertiary)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder private var agents: some View {
    if let chat = subject.session {
      let children = IOSChatAgent.all(startedBy: chat, in: subject.environment)
      if !children.isEmpty {
        Section("Children") {
          ForEach(children) { child in
            agentRow(child)
          }
        }
      }
    }
  }

  @ViewBuilder
  private func agentRow(_ agent: IOSChatAgent) -> some View {
    switch agent {
    case let .started(chat):
      NavigationLink {
        AgentChatScreen(serverId: chat.serverId, sessionId: chat.id)
      } label: {
        Label(chat.title, systemImage: "person.crop.circle")
      }
    case let .inSetup(agent, _):
      Label {
        Text(agent.title)
        if let detail = agent.detail { Text(detail) }
      } icon: {
        Image(systemName: "person.crop.circle")
      }
    }
  }

  @ViewBuilder private var tasks: some View {
    let local = subject.controller?.backgroundTasks ?? []
    if !local.isEmpty || !remoteTasks.isEmpty {
      Section("Tasks") {
        ForEach(local, id: \.id) { task in
          LabeledContent(task.description, value: task.status)
        }
        ForEach(remoteTasks) { task in
          LabeledContent(task.description, value: task.machine.name)
        }
      }
    }
  }

  private func loadTasks() async {
    while !Task.isCancelled {
      if let tasks = try? await subject.client.remoteExecTasks(workspaceId: subject.workspaceId) {
        remoteTasks = tasks
      }
      try? await Task.sleep(for: .seconds(5))
    }
  }
}
