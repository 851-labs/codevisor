import CodevisorCore
import CodevisorUI
import ScreenSharingPane
import SwiftUI

struct ChatInspectorScreen: View {
  let target: ChatInspectorTarget
  let onArchive: (Bot) -> Void

  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var editing: BotEditorTarget?
  @State private var desktop: ChatInspectorDesktop.Session?
  @State private var pager = TabPager(tabs: WorkspaceInspectorTab.allCases, selection: .info)
  @State private var scrolled: Set<WorkspaceInspectorTab> = []
  @State private var media = WorkspaceInspectorMediaModel()
  @State private var menu = FileMenuPrompt()
  @State private var lightbox = FileLightbox()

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
            avatar(for: subject)
              .animation(Motion.page(reduceMotion: reduceMotion), value: compact)
              .accessibilityHidden(true)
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

  private var compact: Bool { scrolled.contains(pager.selection) }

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
      ChatInspectorHeader(name: subject.name, pager: pager, compact: compact)
      TabPagerView(pager) { tab, isActive in
        page(tab, of: subject, isActive: isActive)
          .listStyle(.insetGrouped)
          .contentMargins(.top, 8, for: .scrollContent)
          .onScrollGeometryChange(for: Bool?.self) { geometry in
            let offset = geometry.contentOffset.y + geometry.contentInsets.top
            if offset > 100 { return true }
            if offset <= 0 { return false }
            return nil
          } action: { _, isScrolled in
            switch isScrolled {
            case true?: scrolled.insert(tab)
            case false?: scrolled.remove(tab)
            case nil: break
            }
          }
      }
    }
    .animation(Motion.page(reduceMotion: reduceMotion), value: compact)
    .background(Color(uiColor: .systemGroupedBackground))
    .environment(\.fileOpener, subject.fileOpener(lightbox: lightbox, media: media, menu: menu))
  }

  @ViewBuilder
  private func page(
    _ tab: WorkspaceInspectorTab, of subject: ChatInspectorSubject, isActive: Bool
  ) -> some View {
    switch tab {
    case .info:
      ChatInspectorInfo(subject: subject, isActive: isActive, select: pager.select)
    case .harness:
      ChatInspectorHarness(subject: subject, isActive: isActive)
    case .machine:
      ChatInspectorMachine(subject: subject, isActive: isActive, openDesktop: openDesktop)
    case .media, .links:
      ChatInspectorAttachments(subject: subject, tab: tab, isActive: isActive, model: media)
    case .files:
      ChatInspectorFiles(directory: subject.rootPath, client: subject.client, isActive: isActive)
    }
  }

  private func openDesktop(_ model: ScreenSharingPaneModel) {
    let viewer = ChatInspectorDesktop.Session(model: model)
    model.openedByUser(pane: viewer.id)
    desktop = viewer
  }
}
