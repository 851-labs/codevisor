import SwiftUI
import CodevisorCore
import ACPKit
import CodevisorUI
import StreamMarkdown
import TranscriptKit

extension ChatScreen {
  func composerOverlay(childAgents: ChildAgentsPillContent?, showsReconnect: Bool) -> some View {
    VStack(spacing: ComposerGlassStyle.clusterSpacing) {
      composerAccessoryRow(childAgents: childAgents, showsReconnect: showsReconnect)
      composerPanels
      VoiceCallBanner()
      composerNoticeRail
      ComposerCard(
        controller: controller,
        onTextViewReady: { textView in
          focus.composerTextView = textView
          if let chatId = controller.serverSession?.id {
            focus.registerComposer(textView, forChat: chatId)
          }
        },
        focus: focus,
        focusChatId: controller.serverSession?.id,
        glassNamespace: composerGlassNamespace
      )
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        composerCardHeight = $0
      }
    }
    .onPreferenceChange(ComposerSlashPalettePresentedPreference.self) { isSlashPalettePresented = $0 }
    .padding(.horizontal, Self.composerHorizontalPadding)
    .frame(maxWidth: Self.composerMaxWidth)
    .padding(.bottom, Self.composerBottomMargin)
    .padding(.top, Self.composerTopPadding)
    .frame(maxWidth: .infinity)
    .onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: {
      measuredComposerHeight = $0
    }
    .animation(
      Motion.quick(reduceMotion: reduceMotion),
      value: visibleComposerGlassElements(showsChildAgents: childAgents != nil)
    )
  }

  @ViewBuilder
  private func composerAccessoryRow(childAgents: ChildAgentsPillContent?, showsReconnect: Bool) -> some View {
    if childAgents != nil || showsReconnect {
      ComposerAccessoryRow {
        HStack(spacing: ComposerGlassStyle.clusterSpacing) {
          if let childAgents {
            ChildAgentsPill(content: childAgents, glassNamespace: composerGlassNamespace)
          }
          if showsReconnect {
            TranscriptReconnectIndicator(glassNamespace: composerGlassNamespace)
          }
        }
        .padding(.leading, composerFieldLeadingInset)
        animatingTranscriptScrollControls {
          if showsTranscriptScrollControls {
            transcriptScrollControls
          }
        }
      }
    }
  }

  @ViewBuilder
  private var composerPanels: some View {
    if let todos = controller.visibleTodos {
      TodoPanelView(
        plan: todos,
        isExpanded: $controller.isTodosExpanded,
        glassNamespace: composerGlassNamespace
      )
      .transition(Motion.unfold(reduceMotion: reduceMotion, anchor: .bottom))
      .id(ObjectIdentifier(controller))
    }
    if controller.supportsGoals, !controller.isGoalEditing {
      if let model = controller.model {
        LiveGoalBannerView(
          controller: controller,
          model: model,
          glassNamespace: composerGlassNamespace
        )
        .id(ObjectIdentifier(controller))
      } else if let goal = controller.draftGoal {
        GoalBannerView(
          controller: controller,
          goal: goal,
          glassNamespace: composerGlassNamespace
        )
        .id(ObjectIdentifier(controller))
      }
    }
    if showsPromptQueue {
      PromptQueueView(
        controller: controller,
        glassNamespace: composerGlassNamespace,
        onEditInComposer: { item in
          controller.beginEditingQueuedPrompt(item)
          focus.focusComposer()
        }
      )
      .id(ObjectIdentifier(controller))
    }
  }

  var visibleChildAgents: ChildAgentsPillContent? {
    guard !isReadOnly, !isSlashPalettePresented, let workspaceChildAgents, let chat = controller.serverSession else {
      return nil
    }
    return workspaceChildAgents.pill(for: chat)
  }

  private var composerFieldLeadingInset: CGFloat {
    ComposerSlimLayout.isActive(usesSlimComposer, for: controller) ? ComposerSlimLayout.fieldLeadingInset : 0
  }

  var hasPromptQueue: Bool {
    !presentsBotConversation && controller.hasQueuedMessages
  }

  func updatePromptQueueVisibility(_ hasQueue: Bool) {
    let sentToQueue = queueSends.sentSinceLastCheck(in: controller)
    if hasQueue, !sentToQueue {
      withTransaction(\.disablesAnimations, true) { showsPromptQueue = true }
    } else if hasQueue {
      withAnimation(Motion.entrance(reduceMotion: reduceMotion)) { showsPromptQueue = true }
    } else {
      withAnimation(Motion.glassMorph(reduceMotion: reduceMotion)) { showsPromptQueue = false }
    }
  }

  @ViewBuilder
  var composerNoticeRail: some View {
    if let message = controller.configurationValidationError {
      ComposerNoticeRail(
        message,
        kind: .error,
        actionTitle: "Retry",
        action: {
          Task { await controller.retryExistingSessionCapabilities() }
        }
      )
    } else if let message = controller.configurationAdjustmentMessage {
      ComposerNoticeRail(
        message,
        kind: .warning,
        onDismiss: { controller.dismissConfigurationAdjustment() }
      )
    }
    if let message = controller.modelUnavailableMessage {
      ComposerNoticeRail(
        message,
        kind: .warning,
        onDismiss: { controller.dismissModelUnavailableNotice() }
      )
    }
    if let message = controller.modelFallbackMessage {
      ComposerNoticeRail(
        message,
        kind: .warning,
        systemImage: "arrow.triangle.branch",
        onDismiss: { controller.dismissModelFallback() }
      )
    }
  }

  func visibleComposerGlassElements(showsChildAgents: Bool) -> [ComposerGlassElement] {
    let hasTodos = controller.visibleTodos != nil
    return ComposerGlassElements.visible(
      showsChildAgents: showsChildAgents,
      hasTodos: hasTodos,
      showsGoal: controller.supportsGoals && !controller.isGoalEditing
        && (controller.goal ?? controller.draftGoal) != nil
    )
  }
}
