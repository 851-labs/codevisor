import CodevisorCore
import SwiftUI

public struct FeedThreadView: View {
  private let target: FeedThreadTarget
  private let close: (() -> Void)?
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isEnabled) private var isEnabled
  @State private var position = ScrollPosition(edge: .top)
  @State private var composing: FeedDraft?

  public init(target: FeedThreadTarget, close: (() -> Void)? = nil) {
    self.target = target
    self.close = close
  }

  private var feed: FeedModel { environment.feed }

  public var body: some View {
    let thread = feed.thread(target.rootId)
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if let thread {
          FeedThreadPosts(thread: thread, reply: reply)
        } else {
          ContentUnavailableView("This Post Was Deleted", systemImage: FeedSymbol.name)
            .padding(.top, 60)
        }
      }
      .feedColumn()
    }
    .scrollPosition($position)
    .safeAreaBar(edge: .top, spacing: 0) {
      if let close { FeedThreadHeader(close: close) }
    }
    .modifier(
      FeedComposeButton(title: "Reply", systemImage: "bubble") {
        if let thread { reply(to: thread.root) }
      }
    )
    .sheet(item: $composing) { FeedComposeSheet(draft: $0, posted: showLatest) }
    .task(id: target) { await feed.reloadThread(target.rootId) }
    .onChange(of: FeedReading(hasUnread: feed.hasUnread, isCurrent: isEnabled), initial: true) {
      if isEnabled { feed.markSeen() }
    }
  }

  private func reply(to post: ServerFeedPost) {
    composing = feed.draft(replyingTo: post)
  }

  private func showLatest(_ post: ServerFeedPost) {
    withAnimation(Motion.panel(reduceMotion: reduceMotion)) { position.scrollTo(edge: .bottom) }
  }
}
