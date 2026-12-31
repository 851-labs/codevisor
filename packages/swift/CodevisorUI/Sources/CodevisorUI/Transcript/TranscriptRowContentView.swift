import ACPKit
import CodevisorCore
import CodevisorProtocol
import StreamMarkdown
import SwiftUI
import TranscriptKit

@MainActor
public struct TranscriptRowLeaves {
  public var conversationItem:
    (
      _ item: ConversationItem,
      _ isWaitingOnUser: Bool,
      _ waitingOnBackgroundTask: String?
    ) -> AnyView
  public var assistantTurn:
    (
      _ message: AssistantMessage,
      _ isWaitingOnUser: Bool,
      _ waitingOnBackgroundTask: String?,
      _ presentation: AssistantTurnPresentation
    ) -> AnyView
  public var userMessage: (_ message: UserMessage) -> AnyView
  public var botMessage: (_ message: TranscriptBotMessage, _ content: TranscriptBotMessageContent) -> AnyView
  public var botAuthorAvatar: (_ author: TranscriptBotAuthor) -> AnyView = { _ in AnyView(EmptyView()) }
  public var attachmentThumbnail: (_ file: PreviewFile) -> AnyView
  public var setup: (_ phases: [SessionSetupPhase]) -> AnyView
  public var setupRequest:
    (_ request: TranscriptSetupRequest, _ inBotConversation: Bool, _ controller: SessionController) -> AnyView
  public var interaction:
    (_ interaction: TranscriptInteraction, _ inBotConversation: Bool, _ controller: SessionController) -> AnyView
  public var errorRow: (_ message: String, _ rowID: TranscriptPresentationRow.ID) -> AnyView

  public init(
    conversationItem: @escaping (ConversationItem, Bool, String?) -> AnyView,
    assistantTurn: @escaping (AssistantMessage, Bool, String?, AssistantTurnPresentation) -> AnyView,
    userMessage: @escaping (UserMessage) -> AnyView,
    botMessage: @escaping (TranscriptBotMessage, TranscriptBotMessageContent) -> AnyView,
    attachmentThumbnail: @escaping (PreviewFile) -> AnyView,
    setup: @escaping ([SessionSetupPhase]) -> AnyView,
    setupRequest: @escaping (TranscriptSetupRequest, Bool, SessionController) -> AnyView,
    interaction: @escaping (TranscriptInteraction, Bool, SessionController) -> AnyView,
    errorRow: @escaping (String, TranscriptPresentationRow.ID) -> AnyView
  ) {
    self.conversationItem = conversationItem
    self.assistantTurn = assistantTurn
    self.userMessage = userMessage
    self.botMessage = botMessage
    self.attachmentThumbnail = attachmentThumbnail
    self.setup = setup
    self.setupRequest = setupRequest
    self.interaction = interaction
    self.errorRow = errorRow
  }
}

public struct TranscriptRowContentView: View {
  let row: TranscriptPresentationRow
  let controller: SessionController
  let leaves: TranscriptRowLeaves

  public init(row: TranscriptPresentationRow, controller: SessionController, leaves: TranscriptRowLeaves) {
    self.row = row
    self.controller = controller
    self.leaves = leaves
  }

  public var body: some View {
    rowContent
      .environment(\.transcriptAttachmentThumbnail, TranscriptAttachmentThumbnail(leaves.attachmentThumbnail))
      .environment(\.transcriptQuoteActions, quoteActions)
      .environment(\.textQuoteAction, quoteActions.addText.map(TextQuoteAction.init(add:)))
  }

  private var quoteActions: TranscriptQuoteActions {
    TranscriptQuoteActions(controller: controller, row: row)
  }

  @ViewBuilder
  private var rowContent: some View {
    let isWaitingOnUser = controller.pendingQuestion != nil
    switch row.content {
    case let .message(item, waitingOnBackgroundTask):
      leaves.conversationItem(item, isWaitingOnUser, waitingOnBackgroundTask)
    case let .planDocument(markdown):
      PlanDocumentView(markdown: markdown)
    case .planHeader:
      PlanDocumentHeaderView()
    case let .assistantResult(message, waitingOnBackgroundTask):
      leaves.assistantTurn(message, isWaitingOnUser, waitingOnBackgroundTask, .response)
    case let .workedHeader(header):
      TranscriptWorkedSectionHeaderView(header: header)
    case let .workedLine(line):
      TranscriptWorkedLineRow(line: line)
    case let .assistantChrome(message, slice, waitingOnBackgroundTask):
      leaves.assistantTurn(
        message, isWaitingOnUser, waitingOnBackgroundTask, AssistantTurnPresentation(chromeSlice: slice)
      )
    case let .markdownChunk(chunk):
      TranscriptMarkdownChunkView(chunk: chunk)
    case let .assistantAttachment(attachment):
      TranscriptInlineFile(file: attachment.file, label: attachment.label) {
        leaves.attachmentThumbnail(attachment.file)
      }
    case let .pluginApps(apps):
      PluginAppInlineList(apps: apps)
    case .compactionMarker:
      TranscriptCompactionMarker()
    case let .forkMarker(text):
      TranscriptForkMarker(text: text)
    case let .eventMarker(marker, inBotConversation):
      TranscriptEventRow(marker: marker, inBotConversation: inBotConversation)
    case let .botMessage(message, content, isGroupTail):
      if message.sender == .notice {
        TranscriptBotNoticeRow(text: message.text)
      } else if let app = message.app {
        PluginAppBotBubble(app: app)
      } else if let author = message.author {
        TranscriptAuthoredBubbleRow(avatar: isGroupTail ? leaves.botAuthorAvatar(author) : nil) {
          leaves.botMessage(message, content)
        }
      } else {
        leaves.botMessage(message, content)
      }
    case let .botTimestamp(date):
      TranscriptBotTimestampRow(date: date)
    case let .botAuthorName(name):
      TranscriptBotAuthorNameRow(name: name)
    case let .delivery(id, delivery):
      TranscriptDeliveryRow(
        delivery: delivery,
        sendingSince: controller.sendAttemptStartedAt(id),
        retry: { Task { await controller.retryUnsentMessage(id: id) } },
        delete: {
          if delivery == .awaitingStep {
            Task { await controller.deleteSteer(messageID: id) }
          } else {
            controller.deleteUnsentMessage(id: id)
          }
        },
        sendNow: { Task { await controller.sendSteerNow(messageID: id) } }
      )
    case .botTyping:
      TranscriptBotTypingRow(controller: controller)
    case let .setupRequest(request, inBotConversation):
      leaves.setupRequest(request, inBotConversation, controller)
    case let .interaction(interaction, inBotConversation):
      leaves.interaction(interaction, inBotConversation, controller)
    case let .setup(phases):
      leaves.setup(phases)
    case let .optimistic(message):
      if !message.text.isEmpty || !message.attachments.isEmpty || !message.quotes.isEmpty {
        leaves.userMessage(message)
      }
    case let .backgroundTask(description):
      WaitingOnAgentsLine(description: description)
        .suppressedDuringStreamingTextEntrance()
    case let .updateGate(harnessName):
      ChatActivityRow("Waiting for \(harnessName) to finish updating...")
        .suppressedDuringStreamingTextEntrance()
    case let .connecting(message):
      ChatActivityRow(message)
        .suppressedDuringStreamingTextEntrance()
    case let .sandboxPower(.paused(wakeFailure)):
      SandboxPausedNotice(wakeFailure: wakeFailure, wake: { Task { await controller.wakeSandbox() } })
    case .sandboxPower(.waking):
      ChatActivityRow("Waking sandbox…")
        .suppressedDuringStreamingTextEntrance()
    case let .error(message):
      leaves.errorRow(message, row.id)
    case let .bottomSpacer(height):
      Color.clear.frame(height: height)
    }
  }
}
