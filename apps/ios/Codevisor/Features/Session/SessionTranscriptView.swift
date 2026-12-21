import ACPKit
import CodevisorCore
import CodevisorUI
import StreamMarkdown
import SwiftUI
import UIKit

extension Notification.Name {
  static let codevisorOpenSettings = Notification.Name("codevisor.open-settings")
}

struct SessionTranscriptView: View {
  @Environment(\.openFileDocument) var openFileDocument
  @Environment(\.openSubagent) var openSubagent
  @Environment(\.pluginAppPresenter) var pluginAppPresenter
  static let transcriptMeasurementSchemaVersion = 3
  static let transcriptBottomBreathingRoom: CGFloat = 8
  static let composerBottomMargin: CGFloat = 6
  static let composerSideMargin: CGFloat = 10
  static let botComposerSideMargin: CGFloat = 20

  @Bindable var controller: SessionController
  let presentationSurface: TranscriptPresentationSurface
  var showsRunPickers: Bool = false
  var isReadOnly: Bool = false
  var initialComposerFocusRequest: UUID? = nil
  var onInitialComposerFocusRequestFulfilled: ((UUID) -> Void)? = nil
  var presentationRole: TranscriptPresentationRole = .foreground
  var onSendAnimationCompleted: ((UserSendAnimationRequest) -> Void)? = nil
  var onSendAnimationStarted: ((UserSendAnimationRequest) -> Void)? = nil
  var onComposerWillSend: ((String, CGRect) -> Void)? = nil
  var preservesComposerFocusOnSend = false
  var tracksKeyboardInset = true
  var topChromeWindowBottom: CGFloat = 0
  var layoutNamespaceToken: UUID? = nil
  var composerTextEditorHandoffRole: ComposerTextEditorHandoffRole = .none
  var composerTextEditorHandoffID: UUID? = nil
  @Environment(\.accessibilityReduceMotion) var reduceMotion
  @Environment(\.displayScale) var displayScale
  @Environment(\.dynamicTypeSize) var dynamicTypeSize
  @Environment(\.scenePhase) var scenePhase
  @Environment(\.markdownTheme) var markdownTheme
  @Environment(AppEnvironment.self) var environment
  @State var presentationOwner = UUID()
  var disclosure: TranscriptDisclosureStore { presentationSurface.disclosure }
  var lightbox: FileLightbox { presentationSurface.lightbox }
  @Namespace var composerGlassNamespace
  @State var composerCardHeight: CGFloat = 96
  @State var sendAnimationsStarted = 0
  @State var composerAccessoryHeight: CGFloat = 0
  @State var followsLatest = true
  @State var isAtBottom = true
  @State var earlierHistoryCollapse: TranscriptEarlierHistoryCollapse?
  @State var availableHeight: CGFloat = 600
  @State var transcriptWindowBottom: CGFloat = 0
  @State var chatAreaWindowBottom: CGFloat = 0
  @State var offeredChatWindowFrame: CGRect = .zero
  @State var keyboardOverlap: CGFloat = 0
  @State var voiceCallBarHeight: CGFloat = 0
  @State var reconnectIndicatorHeight: CGFloat = 0
  @Environment(\.returnToVoiceCall) var returnToVoiceCall
  @State var keyboardFreeChatHeight: CGFloat = 0
  @State var keyboardAvoidingChatHeight: CGFloat = 0
  @State var chatBottomSafeArea: CGFloat = 0
  @State var keyboardInset = ChatKeyboardInset()
  @State var holdsQueueEntrance = false
  @State var composerExpanded = false
  @State var scrollCommand = TranscriptScrollCommand()
  @State var historyLoadTask: Task<Void, Never>?
  @State var olderHistoryPresentation = TranscriptPaginationPresentationGate()
  @State var showsInitialLoadingSpinner = false
  @State var projectedRows: [TranscriptVirtualRow] = []
  @State var projectedRowsVersion: UInt64 = 0
  @State var workedRowsVisibilityCache = TranscriptWorkedRowsVisibilityCache()
  @State var projectedSessionID: UUID?
  @State var projectionPublication = TranscriptProjectionPublicationState()
  @State var projectionWorker = TranscriptSettledProjectionWorker()
  @State var ownsVisibleTranscriptLifecycle = false
  var textAnimationVisibility: StreamingTextAnimationVisibility {
    presentationSurface.textAnimationVisibility
  }
  var textAnimationRegistry: StreamingTextAnimationRegistry {
    presentationSurface.textAnimationRegistry
  }
  @State var sendAnimationSourceFrame: CGRect?

  private func installQueuedPromptFlight() {
    controller.onQueuedPromptWillFly = { [weak controller] messageID in
      guard let controller, !UIAccessibility.isReduceMotionEnabled else { return }
      let style = Self.bubbleStyle(for: controller)
      TranscriptQueueSendSources.shared.stageFlight(
        for: messageID,
        session: ObjectIdentifier(controller),
        bubble: style.fill,
        revealsBubbleInFlight: style == .accent
      )
    }
  }

  var userBubbleStyle: UserBubbleStyle { Self.bubbleStyle(for: controller) }

  private static func bubbleStyle(for controller: SessionController) -> UserBubbleStyle {
    controller.presentsBotConversation ? .accent : .standard
  }

  var composerHeight: CGFloat {
    isReadOnly || controller.hidesComposerForAnswer ? 0 : composerCardHeight + composerAccessoryHeight
  }

  var openBot: Bot? {
    guard let session = controller.serverSession else { return nil }
    return environment.bots.bot(forSession: session.id, serverId: session.serverId)
  }

  private var callableBot: Bot? {
    guard controller.presentsBotConversation, !isReadOnly else { return nil }
    return openBot
  }

  var body: some View {
    chat
      .modifier(ProjectCloneSheetPresenter(controller: controller))
      .environment(\.callableBot, callableBot)
      .botMascotOpen(openBot)
      .overlay(alignment: .top) { voiceCallBar }
      .toolbar { voiceCallTimer }
      .fileLightboxSheet(lightbox)
      .fileMenuPrompt(presentationSurface.fileMenuPrompt, share: IOSFileTransfers.transfers.share)
      .acknowledgesPresentedTurnAttention(
        controller: controller,
        presentationRole: presentationRole
      )
      .onAppear { [controller] in
        followsLatest = controller.scrollState?.followMode.followsLatest ?? true
        isAtBottom = controller.scrollState?.isAtBottom ?? true
        updateVisibleTranscriptLifecycle(for: presentationRole)
      }
      .onChange(of: presentationRole) { _, role in
        IOSNavigationDiagnostics.record(
          "transcript.roleChanged", "role=\(role) session=\(diagnosticSessionID)")
        updateVisibleTranscriptLifecycle(for: role)
      }
      .onAppear {
        IOSNavigationDiagnostics.record(
          "transcript.appear", "session=\(diagnosticSessionID) role=\(presentationRole)")
      }
      .onDisappear {
        IOSNavigationDiagnostics.record(
          "transcript.disappear", "session=\(diagnosticSessionID) role=\(presentationRole)")
      }
      .onChange(of: ObjectIdentifier(controller)) { _, _ in
        IOSNavigationDiagnostics.record(
          "transcript.controllerChanged", "session=\(diagnosticSessionID)")
      }
      .onChange(of: projectedRows.isEmpty) { _, isEmpty in
        IOSNavigationDiagnostics.record(
          "transcript.rowsEmptyChanged", "empty=\(isEmpty) session=\(diagnosticSessionID)")
      }
      .onChange(of: controller.isLoadingInitialHistory) { _, loading in
        IOSNavigationDiagnostics.record(
          "transcript.isLoadingInitialHistory", "value=\(loading) session=\(diagnosticSessionID)")
      }
      .onChange(of: controller.settledConversation.count) { old, new in
        IOSNavigationDiagnostics.record(
          "transcript.settledCount", "\(old)->\(new) session=\(diagnosticSessionID)")
      }
      .onChange(of: controller.quoteRevealRequest, initial: true) { _, _ in revealRequestedQuote() }
      .onChange(of: controller.transcriptPickSignal) { _, _ in
        presentationSurface.ensureController().holdViewportForComposerChange()
      }
      .onChange(of: scenePhase, initial: true) { _, phase in
        if phase == .active {
          textAnimationRegistry.resumePlayback()
        } else {
          textAnimationRegistry.suspendPlayback()
        }
      }
      .onDisappear { [controller] in
        historyLoadTask?.cancel()
        historyLoadTask = nil
        projectionWorker.cancel()
        olderHistoryPresentation.cancel()
        publishAttentionFocus(isForeground: false)
        presentationSurface.disappear(owner: presentationOwner)
        TranscriptPresentationSurfaceCache.shared.scheduleTrim()
        if ownsVisibleTranscriptLifecycle {
          ownsVisibleTranscriptLifecycle = false
          controller.presentationClock.viewDidDisappear()
        }
      }
      .environment(\.attachmentImages, attachmentImages)
      .environment(\.fileOpener, fileOpener)
      .task(id: transcriptProjectionRequest) {
        submitProjection()
      }
      .task(id: isLoadingTranscriptContent) {
        showsInitialLoadingSpinner = false
        guard isLoadingTranscriptContent else { return }
        try? await Task.sleep(for: .milliseconds(500))
        guard !Task.isCancelled, isLoadingTranscriptContent else { return }
        showsInitialLoadingSpinner = true
      }
  }

  private var diagnosticSessionID: String {
    controller.serverSession.map { String($0.id.uuidString.prefix(8)) } ?? "draft"
  }

  var isLoadingTranscriptContent: Bool {
    (isPreparingTranscript && projectedRows.isEmpty)
      || (!isSettledEmptyChat && !presentationSurface.hasPresentedContent)
      || (controller.isAwaitingInitialHistory
        && controller.settledConversation.isEmpty
        && !controller.hasActiveItem
        && !controller.hasUnsentBotMessages)
  }

  var attachmentImages: AttachmentImageStore { SessionAttachmentImages.store(for: controller) }

  func updateVisibleTranscriptLifecycle(for role: TranscriptPresentationRole) {
    let shouldOwnLifecycle = role == .foreground
    publishAttentionFocus(isForeground: shouldOwnLifecycle)
    guard shouldOwnLifecycle != ownsVisibleTranscriptLifecycle else { return }
    ownsVisibleTranscriptLifecycle = shouldOwnLifecycle
    if shouldOwnLifecycle {
      presentationSurface.appear(owner: presentationOwner)
      controller.presentationClock.viewDidAppear()
    } else {
      presentationSurface.disappear(owner: presentationOwner)
      controller.presentationClock.viewDidDisappear()
    }
  }

  func publishAttentionFocus(isForeground: Bool) {
    guard let session = controller.serverSession else { return }
    environment.attentionCoordinator.updateFocus(
      owner: ObjectIdentifier(controller),
      session: isForeground
        ? SessionAttentionFocus(serverId: session.serverId, sessionId: session.id)
        : nil
    )
  }

  var isSettledEmptyChat: Bool {
    guard !controller.presentsBotConversation else { return false }
    guard !controller.hasUnsentMessages, controller.setupPhases.isEmpty else { return false }
    guard controller.sessionErrorMessage == nil, controller.sandboxPower == nil else { return false }
    guard !controller.isLoadingInitialHistory else { return false }
    switch controller.status {
    case .connecting, .failed: return false
    case .idle: break
    }
    return controller.settledConversation.isEmpty && !controller.hasActiveItem
  }

  var hasScrollableContent: Bool {
    !controller.settledConversation.isEmpty || controller.hasActiveItem
  }

  var showsScrollToBottom: Bool {
    !composerExpanded && !isAtBottom && hasScrollableContent
  }

  var chatLayers: some View {
    ZStack(alignment: .bottom) {
      Color.clear
        .onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: { height in
          availableHeight = height
        }
        .background {
          WindowFrameProbe { offeredChatWindowFrame = $0 }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      transcriptExtentProbe
      transcript

      if showsInitialLoadingSpinner, isLoadingTranscriptContent {
        ProgressView()
          .controlSize(.small)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
          .padding(.bottom, composerHeight)
          .allowsHitTesting(false)
      }

      TranscriptReconnectStatus(
        controller: controller, isReady: presentationRole == .foreground && !isLoadingTranscriptContent
      ) { showsReconnect in
        if isReadOnly {
          readOnlyScrollControl
            .frame(maxHeight: .infinity, alignment: .bottom)
            .overlay(alignment: .top) {
              if showsReconnect {
                TranscriptReconnectIndicator()
                  .padding(.top, 8)
                  .onGeometryChange(for: CGFloat.self) {
                    $0.size.height
                  } action: {
                    reconnectIndicatorHeight = $0
                  }
                  .onDisappear { reconnectIndicatorHeight = 0 }
                  .padding(.top, topContentClearance)
              }
            }
        } else {
          composerChrome(showsReconnect: showsReconnect)
            .opacity(controller.hidesComposerForAnswer ? 0 : 1)
            .allowsHitTesting(!controller.hidesComposerForAnswer)
            .accessibilityHidden(controller.hidesComposerForAnswer)
            .animation(Motion.quick(reduceMotion: reduceMotion), value: controller.hidesComposerForAnswer)
        }
      }
    }
  }

  func composerCluster(agents: [ChatSession], showsReconnect: Bool) -> some View {
    VStack(spacing: 0) {
      IOSComposerAccessoryStack(
        controller: controller,
        isComposerExpanded: composerExpanded,
        maximumTodoHeight: max(132, min(240, availableHeight * 0.35)),
        glassNamespace: composerGlassNamespace,
        holdsQueueEntrance: holdsQueueEntrance,
        agents: agents,
        showsReconnect: showsReconnect
      ) {
        transcriptScrollControls
      }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: { height in
        if composerAccessoryHeight != height {
          composerAccessoryHeight = height
        }
      }

      composerBar
    }
    .animation(Motion.quick(reduceMotion: reduceMotion), value: composerExpanded)
    .onChange(of: ObjectIdentifier(controller), initial: true) { installQueuedPromptFlight() }
  }

  private var composerBar: some View {
    ComposerBar(
      controller: controller,
      maxHeight: composerMaxHeight,
      collapsedHeight: $composerCardHeight,
      isExpanded: $composerExpanded,
      showsRunPickers: showsRunPickers,
      initialFocusRequest: initialComposerFocusRequest,
      onInitialFocusRequestFulfilled:
        onInitialComposerFocusRequestFulfilled,
      preservesFocusAfterSend: preservesComposerFocusOnSend,
      textEditorHandoffRole: composerTextEditorHandoffRole,
      textEditorHandoffID: composerTextEditorHandoffID,
      sendAnimationsStarted: sendAnimationsStarted,
      glassNamespace: composerGlassNamespace,
      onSendSourceFrameChange: { frame in
        sendAnimationSourceFrame = frame
      },
      onWillSend: { text, delivery in
        if controller.sendLandsInQueue(delivery) {
          TranscriptSendStaging.shared.cancel(session: ObjectIdentifier(controller))
          holdsQueueEntrance = keyboardOverlap > 0 && !preservesComposerFocusOnSend
          return
        }
        if !reduceMotion {
          SentAttachmentThumbnails.prepare(controller.composerAttachments)
          ComposerSendStaging.stage(
            session: ObjectIdentifier(controller),
            sourceFrame: sendAnimationSourceFrame ?? .zero,
            style: userBubbleStyle,
            followsComposer: !preservesComposerFocusOnSend,
            attachmentIDs: flyingAttachmentIDs
          )
        }
        onComposerWillSend?(text, sendAnimationSourceFrame ?? .zero)
      }
    )
  }
}

extension SessionTranscriptView {
  var flyingAttachmentIDs: [String] {
    controller.composerAttachments.map(\.sentFileID)
  }

  var composerMaxHeight: CGFloat {
    max(
      160,
      visibleChatHeight - topContentClearance - Self.composerBottomMargin - 6 - composerAccessoryHeight
    )
  }

  var topChromeClearance: CGFloat {
    guard offeredChatWindowFrame.height > 0, topChromeWindowBottom > 0 else { return 0 }
    return max(0, topChromeWindowBottom - offeredChatWindowFrame.minY)
  }

  @ViewBuilder
  var chat: some View {
    if tracksKeyboardInset {
      keyboardInsetChat
    } else {
      chatLayers
        .background {
          ChatSurfaceBackground()
            .ignoresSafeArea()
        }
        .background { chatAreaExtentProbe }
    }
  }

  var visibleChatHeight: CGFloat {
    let offered = offeredChatWindowFrame
    guard offered.height > 0, let window = UIWindow.codevisorKeyWindow else { return availableHeight }
    let safeBottom = window.bounds.maxY - window.safeAreaInsets.bottom
    let visibleBottom = min(offered.maxY, safeBottom)
    return min(availableHeight, max(0, visibleBottom - offered.minY))
  }

  var transcriptExtentProbe: some View {
    WindowFrameProbe { frame in
      transcriptWindowBottom = frame.maxY
    }
    .modifier(transcriptBottomEdgeExtent)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  var chatAreaExtentProbe: some View {
    WindowFrameProbe { frame in
      chatAreaWindowBottom = frame.maxY
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  var transcriptBottomEdgeExtent: TranscriptBottomEdgeExtent {
    TranscriptBottomEdgeExtent(
      tracksKeyboardInset: tracksKeyboardInset,
      chatBottomSafeArea: chatBottomSafeArea,
      isKeyboardUp: keyboardOverlap > 0
    )
  }

  var transcriptBottomObstruction: CGFloat {
    let belowComposer = max(0, transcriptWindowBottom - chatAreaWindowBottom)
    return composerHeight + Self.composerBottomMargin + belowComposer
  }
}

extension SessionTranscriptView {
  private var visibleAgents: [ChatSession] {
    guard !composerExpanded, let chat = controller.serverSession else { return [] }
    return environment.projectList.children(of: chat)
  }

  func composerChrome(showsReconnect: Bool) -> some View {
    let agents = visibleAgents
    let showsPill = showsReconnect && !composerExpanded
    return GlassEffectContainer(spacing: ComposerGlassStyle.clusterSpacing) {
      composerCluster(agents: agents, showsReconnect: showsPill)
        .frame(maxWidth: VirtualizedTranscriptScrollView.maxRowWidth)
        .overlay(alignment: .topTrailing) {
          if agents.isEmpty, !showsPill {
            GlassEffectContainer(spacing: ComposerGlassStyle.clusterSpacing) {
              transcriptScrollControls
            }
            .offset(y: -ComposerAccessoryRow.height - ComposerGlassStyle.clusterSpacing)
          }
        }
    }
    .animation(Motion.quick(reduceMotion: reduceMotion), value: showsScrollToBottom)
    .animation(Motion.quick(reduceMotion: reduceMotion), value: visibleEarlierHistoryCollapse)
    .padding(
      .horizontal,
      controller.presentsBotConversation ? Self.botComposerSideMargin : Self.composerSideMargin
    )
    .padding(.bottom, Self.composerBottomMargin)
  }

  var readOnlyScrollControl: some View {
    GlassEffectContainer(spacing: ComposerGlassStyle.clusterSpacing) {
      transcriptScrollControls
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
    .animation(Motion.quick(reduceMotion: reduceMotion), value: showsScrollToBottom)
    .animation(Motion.quick(reduceMotion: reduceMotion), value: visibleEarlierHistoryCollapse)
    .padding(.horizontal, 16)
    .padding(.bottom, Self.composerBottomMargin + 10)
  }
}
