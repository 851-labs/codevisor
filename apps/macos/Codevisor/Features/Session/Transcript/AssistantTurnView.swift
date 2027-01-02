import ACPKit
import AppKit
import CodevisorCore
import CodevisorUI
import StreamMarkdown
import SwiftUI
import TranscriptKit

struct AssistantTurnView: View {
  let turn: AssistantTurn
  let turnID: UUID
  let isWaitingOnUser: Bool
  let waitingOnBackgroundTask: String?
  let presentation: AssistantTurnPresentation
  @Environment(\.transcriptController) private var transcriptController
  @Environment(\.openSettings) private var openSettings
  @Environment(\.fileOpener) private var fileOpener
  @Environment(\.streamingTextAnimationVisibility) private var textAnimationVisibility
  @State private var textAnimationPresentation = StreamingTextAnimationPresentation()

  init(
    turn: AssistantTurn,
    turnID: UUID = UUID(),
    isWaitingOnUser: Bool = false,
    waitingOnBackgroundTask: String? = nil,
    presentation: AssistantTurnPresentation = .complete
  ) {
    self.turn = turn
    self.turnID = turnID
    self.isWaitingOnUser = isWaitingOnUser
    self.waitingOnBackgroundTask = waitingOnBackgroundTask
    self.presentation = presentation
  }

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
      }

      if presentation.showsResponse,
        let final = finalText, case let .text(entryID, markdown) = final
      {
        assistantResponse(
          entryID: entryID,
          markdown: markdown,
          animationEnabled: animationEnabled
        )
      }

      if presentation.showsResponse, finalText == nil, !turn.attachments.isEmpty {
        assistantResponse(
          entryID: "attachments",
          markdown: "",
          animationEnabled: animationEnabled
        )
      }

      if presentation.showsEpilogue, let activity, activity.followsResponse {
        AssistantTurnActivityView(activity)
      }

      if presentation.showsEpilogue,
        !turn.isGenerating, let stopDetail = turn.stopDetail
      {
        turnErrorRow(stopDetail)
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
      turnID: turnID,
      entryID: entryID,
      markdown: markdown,
      attachments: turn.attachments,
      isGenerating: turn.isGenerating,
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
      turnID: turnID
    )
    if let textAnimationVisibility {
      textAnimationPresentation.updateVisibility(
        generation: textAnimationVisibility.generation,
        isVisible: textAnimationVisibility.isVisible
      ) {
        TranscriptStreamingTextIdentity.settledStreamIDs(
          turn: turn,
          turnID: turnID
        )
      }
    }
    if turn.hasHydratedWorkedDetails {
      textAnimationPresentation.settleRestoredStreams(
        {
          TranscriptStreamingTextIdentity.settledStreamIDs(
            turn: turn,
            turnID: turnID
          )
        },
        restorationID: turn.detailRevision
      )
    }
    return textAnimationPresentation.animationsEnabled
  }

  private func openMarkdownLink(_ url: URL) -> Bool {
    TranscriptMarkdownFiles.open(url, opener: fileOpener)
  }

  @ViewBuilder
  private func turnErrorRow(_ message: String) -> some View {
    if turn.stopKind == "usageLimit" {
      UsageLimitNotice(
        autoResume: turn.autoResume,
        inBotConversation: transcriptController?.presentsBotConversation == true,
        switchAccount: openHarnessAccountSettings,
        cancelAutoResume: { Task { await transcriptController?.cancelAutoResume() } }
      )
    } else if turn.stopKind == "authRequired"
      || (transcriptController?.errorRequiresHarnessAuthentication == true
        && transcriptController?.errorMessage == message)
    {
      ChatErrorRow(
        message,
        actionTitle: "Sign In",
        action: openHarnessAccountSettings
      )
    } else {
      HarnessFailureNotice(
        failure: turn.harnessFailure ?? .harnessFailed,
        detail: message,
        harnessName: transcriptController?.activeHarnessName,
        inBotConversation: transcriptController?.presentsBotConversation == true,
        retry: retryAction,
        switchAccount: openHarnessAccountSettings,
        openHarnesses: openHarnessSettings
      )
    }
  }

  private var retryAction: (() -> Void)? {
    guard let transcriptController, transcriptController.canRetryTurn(turnID) else { return nil }
    return { Task { await transcriptController.retryTurn(turnID) } }
  }

  private func openHarnessSettings() {
    SettingsRouter.shared.showHarnesses()
    openSettings()
  }

  private func openHarnessAccountSettings() {
    guard let transcriptController,
      let harnessId = transcriptController.activeHarnessId
    else { return openHarnessSettings() }
    SettingsRouter.shared.showHarnessAccounts(
      machineId: transcriptController.project.serverId,
      harnessId: harnessId
    )
    openSettings()
  }
}

#Preview("Answer") {
  ScrollView {
    if case let .assistant(message) = SampleData.conversation[1] {
      AssistantTurnView(turn: message.turn).padding()
    }
  }
  .frame(width: 600, height: 640)
}

#Preview("Thinking") {
  if case let .assistant(message) = SampleData.streamingConversation[1] {
    AssistantTurnView(turn: message.turn).padding().frame(width: 580)
  }
}
