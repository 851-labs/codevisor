import CodevisorCore
import CodevisorUI
import ScreenSharingPane
import SwiftUI

struct ChatInspectorScreen: View {
  let target: ChatInspectorTarget
  let onArchive: (Bot) -> Void

  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  @State private var editing: BotEditorTarget?
  @State private var desktop: ChatInspectorDesktop.Session?
  @State private var tab = WorkspaceInspectorTab.info
  @State private var media = WorkspaceInspectorMediaModel()
  @State private var menu = FileMenuPrompt()
  @State private var lightbox = FileLightbox()
  @State private var compact = false

  var body: some View {
    let subject = ChatInspectorSubject(target: target, environment: environment)
    NavigationStack {
      Group {
        if let subject {
          inspector(subject)
        } else if case .bot = target {
          ContentUnavailableView("Bot Unavailable", systemImage: "sparkles")
        } else {
          ContentUnavailableView("Chat Unavailable", systemImage: "bubble.left.and.exclamationmark.bubble.right")
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Back to Chat", systemImage: "chevron.backward") { dismiss() }
        }
        if let subject {
          ToolbarItem(placement: .principal) {
            avatar(for: subject).accessibilityHidden(true)
          }
          if let bot = subject.bot, !bot.isArchived {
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
    .fullScreenCover(item: $desktop) { ChatInspectorDesktop(session: $0) }
    .fileLightboxSheet(lightbox)
    .fileMenuPrompt(menu, share: IOSFileTransfers.transfers.share)
  }

  @ViewBuilder
  private func avatar(for subject: ChatInspectorSubject) -> some View {
    let size: CGFloat = compact ? 36 : 60
    if let bot = subject.bot {
      BotAvatar(bot: bot, size: size)
    } else {
      HarnessGlyph(
        harnessId: subject.harnessId, fallbackSymbolName: subject.harnessSymbol, size: compact ? 26 : 40
      )
      .foregroundStyle(.primary)
      .frame(width: size, height: size)
    }
  }

  private func inspector(_ subject: ChatInspectorSubject) -> some View {
    VStack(spacing: 0) {
      ChatInspectorHeader(name: subject.name, selection: $tab, compact: compact)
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
      await media.reload(tab, workspaceId: subject.workspaceId, client: subject.client)
    }
  }

  @ViewBuilder
  private func page(_ subject: ChatInspectorSubject) -> some View {
    switch tab {
    case .info:
      ChatInspectorInfo(subject: subject, select: { tab = $0 })
    case .harness:
      ChatInspectorHarness(subject: subject)
    case .machine:
      ChatInspectorMachine(subject: subject, openDesktop: openDesktop)
    case .media, .links:
      List { ChatInspectorAttachments(subject: subject, tab: tab, model: media) }
    case .files:
      ChatInspectorFiles(directory: subject.rootPath, client: subject.client)
    }
  }

  private func openDesktop(_ model: ScreenSharingPaneModel) {
    let viewer = ChatInspectorDesktop.Session(model: model)
    model.openedByUser(pane: viewer.id)
    desktop = viewer
  }
}
