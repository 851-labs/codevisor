import CodevisorCore
import CodevisorUI
import SwiftUI

struct BotInspectorInfo: View {
  let subject: BotInspectorSubject
  let select: (WorkspaceInspectorTab) -> Void
  @State private var size = WorkspaceInspectorCheckoutSize()
  @State private var mirrors = WorkspaceInspectorMirrors()
  @State private var subscriptions = ChatPluginSubscriptionsModel()
  @State private var subscriptionRemovalFailed = false
  @State private var remoteTasks: [ServerRemoteExecTask] = []

  private var bot: Bot { subject.bot }
  private var projects: ProjectListModel { subject.environment.projectList }

  var body: some View {
    List {
      details
      if !bot.record.projects.isEmpty {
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
                  Task { await mirrors.remove(mirror, workspaceId: bot.workspaceId, client: subject.client) }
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
    .task { await size.keepLoading(workspaceId: bot.workspaceId, client: subject.client) }
    .task { await mirrors.keepLoading(workspaceId: bot.workspaceId, client: subject.client) }
    .task { await loadTasks() }
    .task(id: subject.environment.machines.pluginSubscriptionsRevision) {
      await subscriptions.load(sessionId: bot.sessionId, client: subject.client)
    }
  }

  private var details: some View {
    Section("Details") {
      shortcut(.machine, value: subject.machineName)
      shortcut(.harness, value: subject.harnessName)
      if let project = projects.projects.first(where: { $0.serverId == bot.serverId && $0.id == bot.projectId }) {
        LabeledContent("Project", value: project.name)
      }
      if let session = subject.session,
        let checkout = subject.environment.navigationStore.projection.checkout(for: session)
      {
        if let git = checkout.git {
          if let branch = SidebarGitLookups.head(of: git) { LabeledContent("Branch", value: branch) }
          if let pr = git.pullRequest { Link("PR #\(pr.number) · \(pr.title)", destination: pr.url) }
        }
        if let name = checkout.worktreeName { LabeledContent("Worktree", value: name) }
      }
      if let value = size.formatted(for: bot.workspaceId) { LabeledContent("Size", value: value) }
      if let date = bot.createdAt {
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
      let children = projects.children(of: chat)
      if !children.isEmpty {
        Section("Children") {
          ForEach(children) { child in
            NavigationLink {
              AgentChatScreen(serverId: child.serverId, sessionId: child.id)
            } label: {
              Label(child.title, systemImage: "person.crop.circle")
            }
          }
        }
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
      if let tasks = try? await subject.client.remoteExecTasks(workspaceId: bot.workspaceId) {
        remoteTasks = tasks
      }
      try? await Task.sleep(for: .seconds(5))
    }
  }
}
