import CodevisorCore
import CodevisorUI
import ScreenSharingPane
import SwiftUI

struct BotInspectorScreen: View {
  let serverId: String
  let botId: UUID
  let onArchive: (Bot) -> Void

  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  @State private var editing: BotEditorTarget?
  @State private var desktop: BotInspectorDesktop.Session?
  @State private var tab = WorkspaceInspectorTab.info
  @State private var media = WorkspaceInspectorMediaModel()
  @State private var menu = FileMenuPrompt()
  @State private var lightbox = FileLightbox()
  @State private var compact = false

  private var bot: Bot? { environment.bots.bot(serverId: serverId, id: botId) }

  var body: some View {
    NavigationStack {
      Group {
        if let bot {
          inspector(bot)
        } else {
          ContentUnavailableView("Bot Unavailable", systemImage: "sparkles")
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Back to Chat", systemImage: "chevron.backward") { dismiss() }
        }
        if let bot {
          ToolbarItem(placement: .principal) {
            BotAvatar(bot: bot, size: compact ? 36 : 60)
              .accessibilityHidden(true)
          }
          if !bot.isArchived {
            ToolbarItem(placement: .topBarTrailing) {
              Button("Edit") { editing = .edit(bot) }
            }
          }
        }
      }
    }
    .sheet(item: $editing) { target in
      BotEditorView(target: target, environment: environment, onCreated: { _ in }, onArchive: onArchive)
    }
    .fullScreenCover(item: $desktop) { BotInspectorDesktop(session: $0) }
    .fileLightboxSheet(lightbox)
    .fileMenuPrompt(menu, share: IOSFileTransfers.transfers.share)
  }

  private func inspector(_ bot: Bot) -> some View {
    let subject = BotInspectorSubject(bot: bot, environment: environment)
    return VStack(spacing: 0) {
      BotInspectorHeader(name: bot.name, selection: $tab, compact: compact)
      page(subject)
        .listStyle(.insetGrouped)
        .contentMargins(.top, 8, for: .scrollContent)
        .onScrollGeometryChange(for: Bool?.self) { geometry in
          let offset = geometry.contentOffset.y + geometry.contentInsets.top
          if offset > 100 { return true }
          if offset <= 0 { return false }
          return nil
        } action: { _, collapsed in
          if let collapsed { compact = collapsed }
        }
        .id(tab)
    }
    .background(Color(uiColor: .systemGroupedBackground))
    .onChange(of: tab) { compact = false }
    .environment(\.fileOpener, subject.fileOpener(lightbox: lightbox, media: media, menu: menu))
    .task(id: tab) {
      guard tab == .media || tab == .links else { return }
      await media.reload(tab, workspaceId: bot.workspaceId, client: subject.client)
    }
  }

  @ViewBuilder
  private func page(_ subject: BotInspectorSubject) -> some View {
    switch tab {
    case .info:
      BotInspectorInfo(subject: subject, select: { tab = $0 })
    case .harness:
      BotInspectorHarness(subject: subject)
    case .machine:
      BotInspectorMachine(subject: subject, openDesktop: openDesktop)
    case .media, .links:
      List { BotInspectorAttachments(subject: subject, tab: tab, model: media) }
    case .files:
      BotInspectorFiles(directory: subject.bot.rootPath, client: subject.client)
    }
  }

  private func openDesktop(_ model: ScreenSharingPaneModel) {
    let viewer = BotInspectorDesktop.Session(model: model)
    model.openedByUser(pane: viewer.id)
    desktop = viewer
  }
}
