import ACPKit
import CodevisorCore
import CodevisorUI
import StreamMarkdown
import SwiftUI
import UIKit

extension SessionTranscriptView {
  var fileOpener: FileOpener {
    let serverId = controller.project.serverId
    let site = FileOpener.Site(
      rootPath: controller.sessionCwdURL.path, machineId: serverId, client: environment.machines.client(for: serverId))
    var opener = FileOpener(
      identity: HandlerIdentity(presentationOwner), site: site, lightbox: lightbox, openInTab: openFileInTab)
    let images = attachmentImages
    opener.transfers = IOSFileTransfers.transfers
    opener.presentMenu = presentationSurface.fileMenuPrompt.present
    opener.siblings = { [weak controller] file in
      guard let machineFile = file.machineFile, let conversation = controller?.conversation else { return [file] }
      return TranscriptFileGroups.siblings(of: machineFile, in: conversation).map(ViewableFile.init)
    }
    opener.poster = { file in file.machineFile.flatMap { images.memoryPreview(for: $0)?.image } }
    opener.addToChat = { [weak controller] image in controller?.addTranscriptImage(image) }
    return opener
  }

  private var openFileInTab: (@MainActor (String) -> Bool)? {
    guard !controller.presentsBotConversation, let openFileDocument else { return nil }
    return { target in openFileDocument(target, rendered: FileDocumentLocation.opensRendered(target)) }
  }

  var transcriptFileActions: MarkdownFileActions? {
    TranscriptMarkdownFiles.actions(opener: fileOpener)
  }

  func revealRequestedQuote() {
    guard let request = controller.quoteRevealRequest else { return }

    controller.quoteRevealRequest = nil
    let revealer = TranscriptQuoteRevealer(
      controller: controller,
      target: presentationSurface.ensureController().quoteRevealTarget,
      presentsBotConversation: controller.presentsBotConversation
    )
    Task { await revealer.reveal(request.quote) }
  }

  func openMarkdownLink(_ url: URL) -> Bool {
    TranscriptMarkdownFiles.open(url, opener: fileOpener)
  }

  var transcript: some View {
    return ActiveTranscriptProjectionScope(
      controller: controller,
      projectedRows: projectedRows
    ) {
      activeRows, activeRowsVersion, isActiveProjectionPending, isAwaitingFirstActiveProjection,
      activeTextRestorationID in
      let visibleRows = workedRowsVisibilityCache.presentSettled(
        projectedRows,
        sourceVersion: projectedRowsVersion,
        disclosure: disclosure
      )
      let visibleActiveRows = TranscriptWorkedRowsVisibility.present(activeRows, disclosure: disclosure)
      NativeTranscriptView(
        presentationSurface: presentationSurface,
        input: TranscriptSurfaceInput(
          sessionController: controller,
          rows: visibleRows.rows,
          activeRows: visibleActiveRows.rows,
          hiddenActiveStreamIDs: visibleActiveRows.hiddenStreamIDs,
          activeRowsVersion: TranscriptRowSetRevision(
            sourceRevision: activeRowsVersion,
            visibilityRevision: visibleActiveRows.visibilityRevision
          ),
          rowsVersion: TranscriptRowSetRevision(
            sourceRevision: projectedRowsVersion,
            visibilityRevision: visibleRows.visibilityRevision
          ),
          projectionRevision: projectedRowsVersion,
          initialState: controller.scrollState,
          followsLatest: followsLatest,
          hasOlderHistory: hasOlderHistory,
          showsOlderHistoryLoadingIndicator: presentationRole == .foreground
            && olderHistoryPresentation.isPresented,
          olderHistoryPresentationTarget: olderHistoryPresentation.presentationTarget,
          isLoadingInitialHistory: controller.isAwaitingInitialHistory,
          isPreparingInitialProjection: isPreparingTranscript,
          isActiveProjectionPending: isActiveProjectionPending,
          isAwaitingFirstActiveProjection: isAwaitingFirstActiveProjection,
          activeTextRestorationID: activeTextRestorationID,
          layoutFingerprint: transcriptLayoutFingerprint,
          scrollCommand: scrollCommand,
          sendAnimationRequest: controller.userSendAnimationRequest,
          sendAnimationSourceFrame: sendAnimationSourceFrame,
          presentationRole: presentationRole,
          textAnimationRegistry: textAnimationRegistry,
          allowsLiveTextAnimation: textAnimationVisibility.isVisible,
          reduceMotion: reduceMotion,
          scrollIndicatorBottomInset: transcriptBottomObstruction + 6,
          topContentClearance: topContentClearance + reconnectIndicatorHeight,
          bottomContentClearance: transcriptBottomObstruction + Self.transcriptBottomBreathingRoom
        ),
        callbacks: TranscriptSurfaceCallbacks(
          claimSendAnimation: { request in
            controller.claimUserSendAnimation(request)
          },
          rowContent: { row in
            AnyView(
              TranscriptRowContentView(
                row: row, controller: controller, leaves: .iOS(controller: controller)
              )
              .reportsStreamingTextAnimationActivity()
              .environment(environment)
              .environment(\.attachmentImages, attachmentImages)
              .environment(\.fileOpener, fileOpener)
              .environment(\.openFileDocument, openFileDocument)
              .environment(\.openSubagent, openSubagent)
              .markdownFileActions(transcriptFileActions)
              .environment(\.transcriptDisclosure, disclosure)
              .environment(\.transcriptController, controller)
              .environment(
                \.pluginAppHost,
                PluginAppHost(
                  environment: environment, session: controller,
                  presenter: controller.presentsBotConversation ? nil : pluginAppPresenter)
              )
              .environment(\.userBubbleStyle, userBubbleStyle)
              .environment(
                \.streamingTextAnimationVisibility,
                textAnimationVisibility
              )
              .environment(
                \.streamingTextAnimationRegistry,
                textAnimationRegistry
              )
              .environment(
                \.runningSubagentToolCallIds,
                controller.runningSubagentToolCallIds
              )
              .environment(\.markdownTableBleed, 16)
            )
          },
          onViewportChange: { state in
            controller.scrollState = state
          },
          onBottomStateChange: { atBottom in
            DispatchQueue.main.async {
              if isAtBottom != atBottom { isAtBottom = atBottom }
            }
          },
          onFollowStateChange: { follows in
            DispatchQueue.main.async {
              if followsLatest != follows { followsLatest = follows }
            }
          },
          onNearTop: {
            requestOlderHistoryLoad()
          },
          onOlderHistoryPresented: { token in
            DispatchQueue.main.async {
              olderHistoryPresentation.didPresent(token: token)
            }
          },
          onSendAnimationCompleted: { request in
            onSendAnimationCompleted?(request)
          },
          openMarkdownLink: openMarkdownLink,
          markdownFileActions: transcriptFileActions,
          onSendAnimationStarted: { request in
            onSendAnimationStarted?(request)
            Task { @MainActor in
              await Task.yield()
              sendAnimationsStarted &+= 1
            }
          },
          onEarlierHistoryCollapseChange: { collapse in
            DispatchQueue.main.async {
              if earlierHistoryCollapse != collapse { earlierHistoryCollapse = collapse }
            }
          }
        )
      )
    }
    .modifier(transcriptBottomEdgeExtent)
    .onChange(of: controller.userSendSignal) { _, _ in
      followsLatest = true
      scrollCommand.token &+= 1
    }
    .onChange(of: controller.transcriptQuestionRevealSignal) { _, _ in
      followsLatest = true
      scrollCommand.token &+= 1
    }
  }

  var transcriptProjectionRequest: TranscriptProjectionRequest {
    TranscriptProjectionRequest(
      key: controller.transcriptProjectionKey,
      options: .init(
        includesConnectingRow: true,
        presentsBotConversation: controller.presentsBotConversation
      )
    )
  }

  func submitProjection() {
    let request = transcriptProjectionRequest
    if projectedSessionID != request.key.sessionID {
      resetProjection(for: request.key.sessionID)
    }
    projectionWorker.submit(request, input: controller.transcriptProjectionInput) { output in
      publishProjection(output)
    }
  }

  private func resetProjection(for sessionID: UUID) {
    projectedRows = []
    projectedRowsVersion &+= 1
    projectedSessionID = sessionID
    projectionPublication.reset()
  }

  private func publishProjection(_ output: TranscriptSettledProjectionWorker.Output) {
    guard output.request.key.sessionID == projectedSessionID else { return }
    projectedRows = output.rows
    projectedRowsVersion &+= 1
    projectionPublication.publish(output.request)
    olderHistoryPresentation.projectionDidPublish(key: output.request.key, revision: projectedRowsVersion)
  }

  var isPreparingTranscript: Bool {
    projectionPublication.isPending(currentRequest: transcriptProjectionRequest)
  }

  var hasOlderHistory: Bool {
    controller.hasOlderHistory(presentingBotConversation: controller.presentsBotConversation)
  }

  var isLoadingOlderHistory: Bool {
    controller.isLoadingOlderHistory(presentingBotConversation: controller.presentsBotConversation)
  }

  @discardableResult
  func requestOlderHistoryLoad() -> Bool {
    guard historyLoadTask == nil, hasOlderHistory, !isLoadingOlderHistory else { return false }
    guard
      let token = olderHistoryPresentation.begin(
        hasOlderHistory: hasOlderHistory
      )
    else { return false }
    historyLoadTask = Task { @MainActor in
      defer { historyLoadTask = nil }
      let insertedItemCount = await controller.loadOlderHistory(
        presentingBotConversation: controller.presentsBotConversation)
      guard !Task.isCancelled else {
        olderHistoryPresentation.cancel(token: token)
        return
      }
      olderHistoryPresentation.requestDidFinish(
        token: token,
        insertedItemCount: insertedItemCount,
        requiredProjectionKey: insertedItemCount > 0
          ? controller.transcriptProjectionKey
          : nil
      )
      if let publishedRequest = projectionPublication.publishedRequest {
        olderHistoryPresentation.projectionDidPublish(
          key: publishedRequest.key,
          revision: projectedRowsVersion
        )
      }
    }
    return true
  }

  var transcriptLayoutFingerprint: Int {
    var hasher = Hasher()
    hasher.combine(dynamicTypeSize)
    hasher.combine(displayScale)
    hasher.combine(markdownTheme.renderFingerprint)
    if composerTextEditorHandoffRole == .promotionSource, let composerTextEditorHandoffID {
      hasher.combine(composerTextEditorHandoffID)
    } else if let layoutNamespaceToken {
      hasher.combine(layoutNamespaceToken)
    } else {
      hasher.combine(controller.previewCacheNamespace)
    }
    hasher.combine(Self.transcriptMeasurementSchemaVersion)
    return hasher.finalize()
  }
}
