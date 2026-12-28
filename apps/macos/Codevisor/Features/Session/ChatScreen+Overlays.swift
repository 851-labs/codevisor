import SwiftUI
import CodevisorCore
import CodevisorCoreMac
import ACPKit
import CodevisorUI
import StreamMarkdown
import TranscriptKit

extension ChatScreen {
  @ViewBuilder
  var initialLoadingOverlay: some View {
    if let name = controller.offlineEmptyState {
      MachineOfflineView(name: name)
    } else if showsInitialLoadingSpinner, !isInitialTranscriptReady {
      ProgressView()
        .controlSize(.small)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
        .allowsHitTesting(false)
    }
  }

  @ViewBuilder
  var findBarOverlay: some View {
    let model = presentationSurface.findModel
    if model.isPresented {
      TranscriptFindBar(model: model)
        .frame(width: 340)
        .padding(.top, 12)
        .padding(.trailing, 16)
        .transition(.opacity.combined(with: .offset(y: -6)))
    }
  }

  @ViewBuilder
  var livePreviewPiPOverlay: some View {
    let serverId = controller.project.serverId
    let supportsBrowser = environment.machines.statusByMachineId[serverId]?.supportsLivePreview == true
    let computerSource = computerUsePiPSource
    if let chatSessionID = controller.serverSession?.id {
      ComputerUsePiPOverlay(
        model: AgentLivePreviewPiPModel(
          chatSessionID: chatSessionID,
          computer: computerSource.map { ComputerUsePiPModel(chatSessionID: chatSessionID, source: $0) },
          browser: supportsBrowser
            ? BrowserUsePiPModel(chatSessionID: chatSessionID, client: environment.machines.client(for: serverId))
            : nil),
        isTurnRunning: controller.isSending,
        composerHeight: composerHeight,
        onOpenDesktop: openDesktopAction
      )
      .id("\(chatSessionID)/\(computerSource != nil)/\(supportsBrowser)")
    }
  }

  private var openDesktopAction: (() -> Void)? {
    guard let workspaceId = controller.hostWorkspaceId,
      let workspace = environment.workspaces.workspace(id: workspaceId),
      let desktop = environment.machines.desktopMachine(for: workspace.serverId)
    else { return nil }
    return { [environment] in
      MachineDesktopWindows.shared.present(desktop, environment: environment)
    }
  }

  private var computerUsePiPSource: ComputerUsePiPModel.Source? {
    let serverId = controller.project.serverId
    if codevisorMachineIsThisMac(serverId, statusByMachineId: environment.machines.statusByMachineId) {
      return .local
    }
    guard allowsRemoteComputerUsePreview,
      environment.machines.statusByMachineId[serverId]?.supportsComputerUseStreaming == true
    else { return nil }
    let machine = ComputerUsePiPMachine(
      id: serverId, name: environment.machines.machine(for: serverId)?.name ?? "this machine")
    return .remote(machine)
  }

  var transcriptBottomFade: TranscriptBottomFade {
    guard !isReadOnly, !usesSlimComposer, composerCardHeight > 0 else { return .none }
    let cardHeight = composerCardHeight
    let fadeStart = cardHeight * 0.15
    let fadeEnd = max(cardHeight / 2, cardHeight - composerCardStyle.cornerRadius)
    return TranscriptBottomFade(
      clearHeight: cardHeight - fadeEnd + Self.composerBottomMargin,
      fadeHeight: fadeEnd - fadeStart
    )
  }

  func bottomChromeOverlay(showsReconnect: Bool) -> some View {
    let showsPill = showsReconnect && !isReadOnly && !isSlashPalettePresented
    let childAgents = visibleChildAgents
    let hasRow = childAgents != nil || showsPill
    return GlassEffectContainer(spacing: ComposerGlassStyle.clusterSpacing) {
      ZStack(alignment: .bottom) {
        animatingTranscriptScrollControls {
          if showsTranscriptScrollControls, !hasRow {
            transcriptScrollControls
              .frame(height: ComposerAccessoryRow.height)
              .padding(.bottom, transcriptScrollControlsBottomInset)
          }
        }
        if !isReadOnly {
          composerOverlay(childAgents: childAgents, showsReconnect: showsPill)
        }
      }
    }
  }

  func animatingTranscriptScrollControls(@ViewBuilder _ controls: () -> some View) -> some View {
    Group(content: controls)
      .animation(Motion.quick(reduceMotion: reduceMotion), value: isAtBottom)
      .animation(Motion.quick(reduceMotion: reduceMotion), value: earlierHistoryCollapse)
  }

  var showsTranscriptScrollControls: Bool {
    guard !isSlashPalettePresented else { return false }
    return !isAtBottom || earlierHistoryCollapse != nil
  }

  private var transcriptScrollControlsBottomInset: CGFloat {
    guard !isReadOnly else { return Self.composerBottomMargin }
    return composerHeight - Self.composerTopPadding + ComposerGlassStyle.clusterSpacing
  }

  var transcriptScrollControls: some View {
    HStack(spacing: ComposerGlassStyle.clusterSpacing) {
      if let earlierHistoryCollapse {
        collapseStepsButton(earlierHistoryCollapse)
          .glassEffectID(
            ComposerGlassElement.collapseSteps.rawValue,
            in: composerGlassNamespace
          )
          .glassEffectTransition(.matchedGeometry)
      }
      if !isAtBottom {
        scrollToBottomButton
          .glassEffectID(
            ComposerGlassElement.scrollToBottom.rawValue,
            in: composerGlassNamespace
          )
          .glassEffectTransition(.matchedGeometry)
      }
    }
  }

  func collapseStepsButton(_ collapse: TranscriptEarlierHistoryCollapse) -> some View {
    Button {
      collapse {
        controller.disclosure.setExpanded(
          collapse.section.kind.earlierHistoryDisclosureKey(messageID: collapse.section.messageID),
          false
        )
      }
    } label: {
      Label {
        Text("Collapse steps")
          .font(.system(size: 12, weight: .medium))
      } icon: {
        Image(systemName: "arrow.down.and.line.horizontal.and.arrow.up")
          .font(.system(size: 12, weight: .semibold))
      }
      .foregroundStyle(.secondary)
    }
    .buttonStyle(.glass)
    .buttonBorderShape(.capsule)
    .controlSize(.large)
    .help("Collapse earlier steps")
  }

  var scrollToBottomButton: some View {
    Button {
      autoFollow = true
      scrollCommand.token &+= 1
    } label: {
      Image(systemName: "arrow.down")
        .font(.system(size: 12, weight: .semibold))
        .foregroundStyle(.secondary)
    }
    .buttonStyle(.glass)
    .buttonBorderShape(.circle)
    .controlSize(.large)
    .help("Scroll to bottom")
    .accessibilityLabel("Scroll to bottom")
  }
}
