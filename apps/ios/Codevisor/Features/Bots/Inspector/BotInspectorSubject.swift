import CodevisorCore
import CodevisorUI
import Foundation

struct BotInspectorSubject {
  let bot: Bot
  let environment: AppEnvironment

  var session: ChatSession? {
    environment.projectList.session(bot.sessionId, serverId: bot.serverId)
  }

  var controller: SessionController? {
    ChatControllerCache.shared.existingController(sessionId: bot.sessionId, serverId: bot.serverId)
  }

  var client: any CodevisorServerClienting { environment.machines.client(for: bot.serverId) }

  var machineName: String { environment.machines.fleetMachineName(for: bot.serverId) ?? "Machine" }

  var supportsDesktop: Bool { environment.machines.desktopMachine(for: bot.serverId) != nil }

  var harnessName: String {
    HarnessRegistry.displayName(for: session?.harnessId ?? bot.harnessId, reported: controller?.selectedHarness?.name)
  }

  func fileOpener(lightbox: FileLightbox, media: WorkspaceInspectorMediaModel, menu: FileMenuPrompt) -> FileOpener {
    let site = FileOpener.Site(rootPath: bot.rootPath, machineId: bot.serverId, client: client)
    var opener = FileOpener(identity: HandlerIdentity(bot.id), site: site, lightbox: lightbox)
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
