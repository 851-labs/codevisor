import ACPKit
import CodevisorCore
import CodevisorUI
import StreamMarkdown
import SwiftUI
import TranscriptKit

struct AssistantTurnBody: View {
  @Environment(\.transcriptController) private var transcriptController
  @Environment(\.fileOpener) private var fileOpener
  @Environment(\.streamingTextAnimationVisibility) private var textAnimationVisibility
  @State private var textAnimationPresentation = StreamingTextAnimationPresentation()
  let turn: AssistantTurn
  let turnId: UUID
  let isWaitingOnUser: Bool
  let waitingOnBackgroundTask: String?
  let presentation: AssistantTurnPresentation

  init(
    turn: AssistantTurn,
    turnId: UUID,
    isWaitingOnUser: Bool = false,
    waitingOnBackgroundTask: String? = nil,
    presentation: AssistantTurnPresentation = .complete
  ) {
    self.turn = turn
    self.turnId = turnId
    self.isWaitingOnUser = isWaitingOnUser
    self.waitingOnBackgroundTask = waitingOnBackgroundTask
    self.presentation = presentation
  }

  private var isGenerating: Bool { turn.isGenerating }

  var body: some View {
    let animationEnabled = prepareTextAnimationPresentation()
    let finalText = turn.finalText
    let activity = AssistantTurnActivity.resolve(
      turn: turn, isWaitingOnUser: isWaitingOnUser,
      sessionActivity: transcriptController?.transcriptActivityOverride,
      backgroundTask: waitingOnBackgroundTask)
    VStack(alignment: .leading, spacing: 14) {
      if presentation.showsActivity, activity.map({ !$0.followsResponse }) ?? turn.reservesActivitySlot {
        AssistantTurnActivitySlot(activity, turn: turn)
      }
      if presentation.showsResponse {
        ForEach(turn.generatedImageActivity) { call in
          ImageGenerationActivityView(call: call)
        }
        if case let .text(entryID, markdown) = finalText {
          assistantResponse(
            entryID: entryID,
            markdown: markdown,
            animationEnabled: animationEnabled
          )
        }
        if finalText == nil, !turn.attachments.isEmpty {
          assistantResponse(
            entryID: "attachments",
            markdown: "",
            animationEnabled: animationEnabled
          )
        }
      }
      if presentation.showsEpilogue {
        if let activity, activity.followsResponse {
          AssistantTurnActivityView(activity)
        }
        if !isGenerating, let stopDetail = turn.stopDetail {
          turnErrorRow(stopDetail)
        }
      }
    }
    .markdownLinkHandler(openMarkdownLink)
    .markdownFileActions(TranscriptMarkdownFiles.actions(opener: fileOpener))
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder
  private func assistantResponse(
    entryID: String,
    markdown: String,
    animationEnabled: Bool
  ) -> some View {
    StreamingAssistantResponseView(
      turnID: turnId,
      entryID: entryID,
      markdown: markdown,
      attachments: turn.attachments,
      isGenerating: isGenerating,
      animationPresentation: textAnimationPresentation,
      animationEnabled: animationEnabled
    ) { file, label in
      TranscriptInlineFile(file: file, label: label) {
        AttachmentThumbnailView(file: file)
      }
    }
  }

  private func prepareTextAnimationPresentation() -> Bool {
    textAnimationPresentation.establishBaseline(
      settling: turn,
      turnID: turnId
    )
    if let textAnimationVisibility {
      textAnimationPresentation.updateVisibility(
        generation: textAnimationVisibility.generation,
        isVisible: textAnimationVisibility.isVisible
      ) {
        TranscriptStreamingTextIdentity.settledStreamIDs(
          turn: turn,
          turnID: turnId
        )
      }
    }
    if turn.hasHydratedWorkedDetails {
      textAnimationPresentation.settleRestoredStreams(
        {
          TranscriptStreamingTextIdentity.settledStreamIDs(
            turn: turn,
            turnID: turnId
          )
        },
        restorationID: turn.detailRevision
      )
    }
    return textAnimationPresentation.animationsEnabled
  }

  @ViewBuilder
  private func turnErrorRow(_ message: String) -> some View {
    if turn.stopKind == "usageLimit" {
      UsageLimitNotice(
        autoResume: turn.autoResume,
        inBotConversation: transcriptController?.presentsBotConversation == true,
        switchAccount: requestHarnessSignIn,
        cancelAutoResume: { [weak transcriptController] in
          Task { await transcriptController?.cancelAutoResume() }
        }
      )
    } else if turn.stopKind == "authRequired"
      || (transcriptController?.errorRequiresHarnessAuthentication == true
        && transcriptController?.errorMessage == message)
    {
      ChatErrorRow(
        message,
        actionTitle: "Sign In",
        action: requestHarnessSignIn
      )
    } else {
      HarnessFailureNotice(
        failure: turn.harnessFailure ?? .harnessFailed,
        detail: message,
        harnessName: transcriptController?.activeHarnessName,
        inBotConversation: transcriptController?.presentsBotConversation == true,
        retry: retryAction,
        switchAccount: requestHarnessSignIn,
        openHarnesses: openHarnessSettings
      )
    }
  }

  private var retryAction: (() -> Void)? {
    guard let transcriptController, transcriptController.canRetryTurn(turnId) else { return nil }
    return { Task { await transcriptController.retryTurn(turnId) } }
  }

  private func openHarnessSettings() {
    NotificationCenter.default.post(name: .codevisorOpenSettings, object: SettingsDestination.section("agents"))
  }

  private func requestHarnessSignIn() {
    guard let transcriptController, let harnessId = transcriptController.activeHarnessId else { return }
    HarnessSignInRequest(serverId: transcriptController.project.serverId, harnessId: harnessId).post()
  }

  private func openMarkdownLink(_ url: URL) -> Bool {
    TranscriptMarkdownFiles.open(url, opener: fileOpener)
  }
}
