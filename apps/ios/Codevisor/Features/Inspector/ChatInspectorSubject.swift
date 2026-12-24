import CodevisorCore
import CodevisorUI
import Foundation

struct ChatInspectorSubject {
  let environment: AppEnvironment
  let bot: Bot?
  let session: ChatSession?
  let workspaceId: UUID
  let sessionId: UUID
  let serverId: String
  let name: String
  let rootPath: String
  let project: Project?
  let git: ServerWorkspaceGit?
  let worktreeName: String?
  let createdAt: Date?
  let harnessId: String

  init?(target: ChatInspectorTarget, environment: AppEnvironment) {
    self.environment = environment
    switch target {
    case let .bot(serverId, id):
      guard let bot = environment.bots.bot(serverId: serverId, id: id) else { return nil }
      self.bot = bot
      session = environment.projectList.session(bot.sessionId, serverId: serverId)
      workspaceId = bot.workspaceId
      sessionId = bot.sessionId
      self.serverId = serverId
      name = bot.name
      rootPath = bot.rootPath
      project = environment.projectList.projects.first { $0.serverId == serverId && $0.id == bot.projectId }
      let checkout = session.flatMap { environment.navigationStore.projection.checkout(for: $0) }
      git = checkout?.git
      worktreeName = checkout?.worktreeName
      createdAt = bot.createdAt
      harnessId = session?.harnessId ?? bot.harnessId
    case let .agent(serverId, sessionId, workspaceId):
      guard let chat = environment.projectList.session(sessionId, serverId: serverId),
        let workspace = environment.navigationStore.workspaceEntries.entry(workspaceId).workspace,
        let project = environment.projectList.projects.first(where: {
          $0.serverId == serverId && $0.id == chat.projectId
        })
      else { return nil }
      bot = nil
      session = chat
      self.workspaceId = workspaceId
      self.sessionId = sessionId
      self.serverId = serverId
      let title = workspace.title(ofChat: chat)
      name = title.isEmpty ? "New Chat" : title
      let checkout = environment.navigationStore.projection.checkout(for: chat)
      rootPath = checkout?.path ?? chat.cwd ?? workspace.rootDirectory ?? project.folderURL.path
      self.project = project
      git = checkout?.git ?? workspace.git
      worktreeName = checkout?.worktreeName ?? chat.worktreeName ?? workspace.worktreeName
      createdAt = chat.createdAt
      harnessId = chat.harnessId
    }
  }

  var controller: SessionController? {
    ChatControllerCache.shared.existingController(sessionId: sessionId, serverId: serverId)
  }

  var client: any CodevisorServerClienting { environment.machines.client(for: serverId) }

  var machineName: String { environment.machines.fleetMachineName(for: serverId) ?? "Machine" }

  var supportsDesktop: Bool { environment.machines.desktopMachine(for: serverId) != nil }

  private var harness: ServerHarness? {
    controller?.harnesses.first { $0.id == harnessId }
  }

  var harnessSymbol: String { harness?.symbolName ?? "cpu" }

  var harnessName: String {
    HarnessRegistry.displayName(for: harnessId, reported: harness?.name)
  }

  func fileOpener(lightbox: FileLightbox, media: WorkspaceInspectorMediaModel, menu: FileMenuPrompt) -> FileOpener {
    let site = FileOpener.Site(rootPath: rootPath, machineId: serverId, client: client)
    var opener = FileOpener(identity: HandlerIdentity(sessionId), site: site, lightbox: lightbox)
    opener.presentMenu = menu.present
    opener.transfers = IOSFileTransfers.transfers
    opener.siblings = { file in
      guard case .attachment = file.machineFile?.source else { return [file] }
      return media.media.map { ViewableFile(Self.preview($0)) }
    }
    return opener
  }

  static func preview(_ item: ServerWorkspaceMedia) -> PreviewFile {
    PreviewFile(
      source: .attachment(fileId: item.id), name: item.attachment.name,
      mimeType: item.attachment.mimeType, kind: item.isVideo ? .file : .image)
  }
}
