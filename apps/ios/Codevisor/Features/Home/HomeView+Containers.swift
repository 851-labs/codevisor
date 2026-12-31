import CodevisorCore
import CodevisorUI
import SwiftUI

extension HomeView {
  var homeRoot: some View {
    homeRootContent
      .background {
        VerticalBarEdgeReader { isVertical in
          guard barsAreVertical != isVertical else { return }
          barsAreVertical = isVertical
          IOSNavigationDiagnostics.record("home.barsVertical", "value=\(isVertical)")
        }
      }
  }

  @ViewBuilder
  private var homeRootContent: some View {
    if showsSampleSidebar {
      #if DEBUG
        sampleSidebar
      #endif
    } else if !hasRemoteMachines {
      if environment.navigationRosterStatus == .unverified {
        refreshableState(allowsStateHitTesting: false) {
          HomeNavigationSyncView(state: .loading(machineName: "your machines"))
        }
      } else {
        noMachineState
      }
    } else {
      refreshableNavigationContent
        .modifier(SectionPromptModifier(prompt: $sectionPrompt, store: environment.workspaceSections))
        .modifier(SectionPromptModifier(prompt: $botSectionPrompt, store: environment.botSections))
    }
  }

  var stackContainer: some View {
    NavigationStack(path: $navigation.path) {
      homeRoot
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          homeSidebarToolbar
          newChatToolbarItems
        }
        .navigationDestination(for: HomeRoute.self) { route in
          stackDestination(route)
        }
        .sheet(item: $presentedNewChatFlow, onDismiss: handleNewChatSheetDismissed) {
          flow in
          newChatSheet(flow)
        }
    }
    .environment(\.hostedBotHeaderWindowBottom, botHeaderWindowBottom)
    .overlay(alignment: .top) { stackBotHeader }
  }

  @ViewBuilder
  private var stackBotHeader: some View {
    Group {
      if case let .bot(serverId, botId)? = path.last,
        let bot = environment.bots.bot(serverId: serverId, id: botId),
        environment.botThreads.openThread(of: bot) == nil
      {
        BotConversationHeader(bot: bot) { inspectedChat = .bot(bot) }
          .background {
            WindowFrameProbe { botHeaderWindowBottom = $0.maxY }
          }
          .transition(.opacity)
      }
    }
    .animation(Motion.quick(reduceMotion: reduceMotion), value: path.last)
  }

  @ViewBuilder
  func stackDestination(_ route: HomeRoute) -> some View {
    switch route {
    case let .workspace(
      serverId,
      workspaceId,
      anchorSessionId,
      preferredChatSessionId,
      preferredPaneId,
      preferredLeafId
    ):
      workspaceDestination(
        serverId: serverId,
        workspaceId: workspaceId,
        anchorSessionId: anchorSessionId,
        preferredChatSessionId: preferredChatSessionId,
        preferredPaneId: preferredPaneId,
        preferredLeafId: preferredLeafId
      )
    case let .newChat(serverId):
      draftDestination(serverId: serverId)
    case let .bot(serverId, botId):
      BotConversationScreen(
        serverId: serverId, botId: botId, showsHeader: false,
        onOpenDetails: { inspectedChat = .bot($0) })
    case let .agent(serverId, sessionId, workspaceId):
      AgentChatScreen(serverId: serverId, sessionId: sessionId, workspaceId: workspaceId)
    case .feed:
      FeedScreen { openRoute(.feedThread($0)) }
    case let .feedThread(target):
      FeedThreadScreen(target: target)
    }
  }
}
