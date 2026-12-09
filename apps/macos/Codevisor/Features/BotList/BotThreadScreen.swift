import CodevisorCore
import CodevisorUI
import SwiftUI

struct BotThreadScreen: View {
  let bot: Bot
  let thread: ServerThread
  let controller: SessionController
  let surface: TranscriptPresentationSurface
  let focus: TerminalFocusController
  @Environment(AppEnvironment.self) private var environment

  var body: some View {
    ChatScreen(
      controller: controller,
      focus: focus,
      presentationSurface: surface,
      isReadOnly: true,
      presentsBotConversation: true
    )
    .environment(\.transcriptTopBar, .windowToolbar(minimumHeight: headerHeight))
    .overlay(alignment: .top) {
      header
        .ignoresSafeArea(edges: .top)
    }
    .id(thread.threadId)
    .task(id: thread.threadId) {
      await environment.botThreads.loadMessages(in: thread.threadId, serverId: bot.serverId)
    }
    .onChange(of: presented, initial: true) { _, presented in
      controller.presentThread(presented.conversation, hasOlder: presented.hasOlder)
    }
    .onAppear {
      controller.loadOlderThreadMessages = { [botThreads = environment.botThreads, thread, bot] in
        await botThreads.loadOlderMessages(in: thread.threadId, serverId: bot.serverId)
      }
    }
  }

  private var presented: PresentedThread {
    PresentedThread(
      conversation: .thread(environment.botThreads.messages(in: thread.threadId), in: thread),
      hasOlder: environment.botThreads.threadsWithOlderMessages.contains(thread.threadId))
  }

  private var isVoiceChat: Bool {
    VoiceAssistant.takesPart(in: thread)
  }

  private var headerHeight: CGFloat {
    isVoiceChat ? BotConversationTopBar.toolbarHeight : BotConversationHeader.height
  }

  @ViewBuilder private var header: some View {
    if isVoiceChat {
      VoiceChatTitle()
        .frame(height: BotConversationTopBar.toolbarHeight)
    } else {
      BotThreadHeader(bot: bot, participant: other)
    }
  }

  private var other: ServerThreadParticipant? {
    environment.botThreads.other(in: thread, than: bot)
  }
}

private struct BotThreadHeader: View {
  let bot: Bot
  let participant: ServerThreadParticipant?

  var body: some View {
    VStack(spacing: -BotConversationHeader.overlap) {
      ThreadGroupAvatar(bot: bot, participant: participant, size: BotConversationHeader.avatarSize)
        .botHeaderAvatarShadow()
      Text(title)
        .font(.headline)
        .lineLimit(1)
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .glassEffect(.regular, in: nameShape)
        .botHeaderNameContactShadow(nameShape)
    }
    .padding(.top, 4)
    .frame(height: BotConversationHeader.height, alignment: .top)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Thread between \(title)")
  }

  private var nameShape: BotConversationHeaderNameShape {
    BotConversationHeaderNameShape(
      avatarSize: BotConversationHeader.avatarSize, overlap: BotConversationHeader.overlap)
  }

  private var title: String {
    "\(bot.name) & \(participant?.threadDisplayName ?? "Agent")"
  }
}
