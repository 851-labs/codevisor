import CodevisorCore
import SwiftUI

public struct FeedTimelineView: View {
  private static let topTolerance: CGFloat = 40

  private let open: (FeedThreadTarget) -> Void
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.isEnabled) private var isEnabled
  @State private var position = ScrollPosition(edge: .top)
  @State private var readingSince: String?
  @State private var composing: FeedDraft?

  public init(open: @escaping (FeedThreadTarget) -> Void) {
    self.open = open
  }

  private var feed: FeedModel { environment.feed }

  public var body: some View {
    let threads = feed.listedThreads(asOf: readingSince)
    let lastNew = feed.lastNewThread(asOf: readingSince)
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(threads) { thread in
          FeedThreadRow(thread: thread, open: { open(FeedThreadTarget(thread)) }, reply: reply)
            .padding(.vertical, FeedLayout.rowPadding)
          if thread.id == lastNew { FeedNewDivider() } else { Divider() }
        }
        FeedTimelineFooter(isEmpty: threads.isEmpty, compose: startPost)
      }
      .feedColumn()
      .animation(Motion.listReflow(reduceMotion: reduceMotion), value: threads.map(\.id))
    }
    .scrollPosition($position)
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top < Self.topTolerance
    } action: { _, isAtTop in
      readingSince = isAtTop ? nil : feed.newestPostAt
    }
    .overlay(alignment: .top) {
      FeedWaitingPosts(count: feed.waitingThreads(since: readingSince), show: showNewest)
    }
    .modifier(
      FeedComposeButton(
        title: "New Post", systemImage: "square.and.pencil", isShown: !threads.isEmpty, compose: startPost)
    )
    .sheet(item: $composing) { FeedComposeSheet(draft: $0, posted: posted) }
    .refreshable { await feed.refresh() }
    .task { await feed.activate() }
    .onChange(of: FeedReading(unreadCount: feed.unreadCount, isCurrent: isCurrent), initial: true) { before, now in
      if now.isCurrent { feed.markSeen(whileReading: before.isCurrent) }
    }
  }

  private var isCurrent: Bool { isEnabled && readingSince == nil && scenePhase == .active }

  private func startPost() {
    composing = feed.draft()
  }

  private func reply(to post: ServerFeedPost) {
    composing = feed.draft(replyingTo: post)
  }

  private func posted(_ post: ServerFeedPost) {
    if post.isRoot { showNewest() }
  }

  private func showNewest() {
    withAnimation(Motion.panel(reduceMotion: reduceMotion)) {
      readingSince = nil
      position.scrollTo(edge: .top)
    }
  }
}
